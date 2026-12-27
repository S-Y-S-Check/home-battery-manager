import { describe, expect, it } from 'vitest';
import { trialNeed, type LiveNeed } from '../lib/ems/live-needs';
import { start } from './backup/app-world';

/** 0.7.2 [S]: app.ts: no Live while a change is on trial, whoever asks. */

const trial = (): LiveNeed[] => [trialNeed('14:12', 'nl')];

describe('[S] Live waits for the end of the trial', () => {
  it('for the flow card, and for the setting, whoever writes it', async () => {
    const x = start({ needs: trial });
    x.kick.mockClear();
    await expect(x.flow('live')).rejects.toThrow('De app kijkt nog tot 14:12');
    expect(x.saved.emsMode).toBe('shadow');
    x.set('emsMode', 'live');
    expect(x.saved.emsMode).toBe('shadow');
    // The plan never ran with it.
    expect(x.kick.mock.results.map(r => r.value)).not.toContain('live');
    expect(x.message).toHaveBeenCalledWith(
      'steer',
      expect.stringContaining('De app kijkt nog tot 14:12')
    );
    // Off and Shadow go on as ever.
    await x.flow('off');
    expect(x.saved.emsMode).toBe('off');
  });

  it.each(['trial', 'nothing'] as const)(
    'also when it was written while the app was down (%s)',
    async did => {
      const x = start({
        plain: false,
        did,
        settings: { emsMode: 'live', emsMains: '1x35' },
        needs: did === 'trial' ? trial : undefined,
      });
      await x.letGo();
      // Live that was on stays on at every other start.
      const back = did === 'trial';
      expect(x.saved.emsMode).toBe(back ? 'shadow' : 'live');
      const said = (x.message.mock.calls as unknown[][]).filter(
        ([kind]) => kind === 'steer'
      );
      expect(said.map(([, text]) => String(text))).toEqual(
        back ? [expect.stringContaining('De app kijkt nog tot 14:12')] : []
      );
    }
  );

  it('stands before what the plan service asks, for the page too', () => {
    const x = start({ needs: trial });
    expect(x.app.liveNeeds()?.map(n => n.code)).toEqual(['trial', 'mains']);
    (x.app as unknown as { shadowService: null }).shadowService = null;
    expect(x.app.liveNeeds()).toBeNull();
  });
});
