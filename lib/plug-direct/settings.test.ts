import { describe, expect, it } from 'vitest';
import {
  capabilitiesToRemove,
  mayHaveSwitch,
  parsePlugSettings,
} from './settings';

describe('parsePlugSettings', () => {
  it('a device from before 0.6.7 stays on the battery, without a switch', () => {
    for (const raw of [null, undefined, {}, 'x']) {
      expect(parsePlugSettings(raw)).toEqual({
        route: 'battery',
        host: '',
        port: undefined,
        switchable: false,
      });
    }
  });

  it('only a real tick turns switching on', () => {
    for (const switchable of ['true', 1, null, undefined, false]) {
      expect(parsePlugSettings({ switchable }).switchable).toBe(false);
    }
    expect(parsePlugSettings({ switchable: true }).switchable).toBe(true);
  });
});

describe('the switch and the extra tiles', () => {
  const has = () => true;
  const direct = parsePlugSettings({ route: 'direct' });
  const ticked = parsePlugSettings({ route: 'direct', switchable: true });
  const battery = parsePlugSettings({ route: 'battery', switchable: true });

  it('no switch through the battery, whatever is ticked', () => {
    expect(mayHaveSwitch(battery)).toBe(false);
    expect(mayHaveSwitch(direct)).toBe(false);
    expect(mayHaveSwitch(ticked)).toBe(true);
  });

  it('takes away what the route does not read', () => {
    expect(capabilitiesToRemove(ticked, has)).toEqual([]);
    expect(capabilitiesToRemove(direct, has)).toEqual(['onoff']);
    expect(capabilitiesToRemove(battery, has)).toEqual([
      'onoff',
      'measure_voltage',
      'measure_current',
      'meter_power',
    ]);
    // Never the two tiles every plug has.
    expect(capabilitiesToRemove(battery, () => false)).toEqual([]);
  });
});
