import { describe, expect, it } from 'vitest';
import { PROFILE_KEY, readProfileOptions } from './profile-options';

describe('the switch "Slim verbruiksprofiel" (0.5.6)', () => {
  it('is on without a stored value, and with anything odd', () => {
    expect(PROFILE_KEY).toBe('profileOptions');
    for (const raw of [undefined, null, '', 'x', 3, [], {}, { smart: 'no' }]) {
      expect(readProfileOptions(raw)).toEqual({ smart: true });
    }
  });

  it('is off only when switched off', () => {
    expect(readProfileOptions({ smart: false })).toEqual({ smart: false });
    expect(readProfileOptions({ smart: true })).toEqual({ smart: true });
  });
});
