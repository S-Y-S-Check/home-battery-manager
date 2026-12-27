import { describe, expect, it } from 'vitest';
import { execModeOf, TILE_UNKNOWN } from '../ems/steer';
import {
  modeOptionsNeedUpdate,
  planEmsCommand,
  TARGET_POWER_MODE_VALUES,
  tileMode,
} from './ems-command';

describe('planEmsCommand', () => {
  it('switches to self-consumption when the mode changes to device', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'device' },
        currentMode: 'homey',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'self_consumption' });
  });

  // Verified on a JET: the battery abandons a live setpoint within about 20s
  // of this write, which is what proves register 3003 was cleared.
  it('switches to self-consumption even when the mode was already device', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'device' },
        currentMode: 'device',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'self_consumption' });
  });

  it('applies the stored setpoint when the mode changes to homey', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'homey' },
        currentMode: 'device',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'target_power', watts: 500 });
  });

  it('applies a changed setpoint while already in homey mode', () => {
    expect(
      planEmsCommand({
        changed: { target_power: -300 },
        currentMode: 'homey',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'target_power', watts: -300 });
  });

  it('prefers the changed setpoint over the stored one when both arrive', () => {
    expect(
      planEmsCommand({
        changed: { target_power: 800, target_power_mode: 'homey' },
        currentMode: 'device',
        currentTargetPower: 0,
      })
    ).toEqual({ kind: 'target_power', watts: 800 });
  });

  // Moving the slider while the battery runs its own AI must not write: the
  // value is stored for the next switch to Homey control, and the protocol
  // silently drops a share of writes, so a pointless one is not free.
  it('does nothing when only the setpoint moves while the mode is device', () => {
    expect(
      planEmsCommand({
        changed: { target_power: 800 },
        currentMode: 'device',
        currentTargetPower: 0,
      })
    ).toEqual({ kind: 'none' });
  });

  // A freshly paired device has a null setpoint. Number(null) is 0, so the
  // battery correctly did nothing and it read as a failed switch instead.
  it('defaults a null setpoint to zero rather than coercing it silently', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'homey' },
        currentMode: 'device',
        currentTargetPower: null,
      })
    ).toEqual({ kind: 'target_power', watts: 0 });
  });

  it('defaults an unparseable setpoint to zero instead of NaN', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'homey' },
        currentMode: 'device',
        currentTargetPower: 'not a number',
      })
    ).toEqual({ kind: 'target_power', watts: 0 });
    expect(
      planEmsCommand({
        changed: { target_power: undefined },
        currentMode: 'homey',
        currentTargetPower: undefined,
      })
    ).toEqual({ kind: 'target_power', watts: 0 });
  });

  it('treats a zero setpoint as a real command, not an absent one', () => {
    expect(
      planEmsCommand({
        changed: { target_power: 0 },
        currentMode: 'homey',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'target_power', watts: 0 });
  });

  it('falls back to the current mode when the batch carries no mode', () => {
    expect(
      planEmsCommand({
        changed: {},
        currentMode: 'homey',
        currentTargetPower: 250,
      })
    ).toEqual({ kind: 'target_power', watts: 250 });
  });

  // 0.2.8: plain self-consumption without the vendor AI (the maker's set).
  it('switches to local self-consumption when the mode changes to self', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'self' },
        currentMode: 'homey',
        currentTargetPower: 500,
      })
    ).toEqual({ kind: 'self_consumption_local' });
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'self' },
        currentMode: 'device',
        currentTargetPower: 0,
      })
    ).toEqual({ kind: 'self_consumption_local' });
  });

  it('does nothing when only the setpoint moves while the mode is self', () => {
    expect(
      planEmsCommand({
        changed: { target_power: 800 },
        currentMode: 'self',
        currentTargetPower: 0,
      })
    ).toEqual({ kind: 'none' });
  });

  it('goes from self back to the AI mode with the AI register set', () => {
    expect(
      planEmsCommand({
        changed: { target_power_mode: 'device' },
        currentMode: 'self',
        currentTargetPower: 0,
      })
    ).toEqual({ kind: 'self_consumption' });
  });
});

// 0.7.2: Homey has no value for the tile of a battery that was just added.
describe('tileMode', () => {
  const battery = (tile: unknown, there: boolean, answered: unknown = 'x') => ({
    getAvailable: () => there,
    getCapabilityValue: (id: string) =>
      id === 'target_power_mode'
        ? tile
        : id === 'battery_last_update'
          ? answered
          : 0,
  });

  it('an empty tile of a battery that is there: not known, and no mode of the tile', () => {
    expect(tileMode(battery(null, true))).toBe(TILE_UNKNOWN);
    expect(tileMode(battery(undefined, true))).toBe(TILE_UNKNOWN);
    expect(tileMode(battery(null, false))).toBe(null);
    // Added a moment ago: Homey says "available", but it gave nothing yet.
    expect(tileMode(battery(null, true, null))).toBe(null);
    // Neither way of self-consumption the user can choose: the first order of
    // Live goes out, whatever the plan wants.
    expect(TARGET_POWER_MODE_VALUES.map(v => v.id)).not.toContain(TILE_UNKNOWN);
    expect(execModeOf(TILE_UNKNOWN, 'self')).not.toBe('device');
    expect(execModeOf(TILE_UNKNOWN, 'device')).not.toBe('device');
  });

  it('a tile that says something stays as it is, there or not', () => {
    for (const { id } of TARGET_POWER_MODE_VALUES) {
      expect(tileMode(battery(id, true))).toBe(id);
      expect(tileMode(battery(id, false))).toBe(id);
      expect(tileMode(battery(id, true, null))).toBe(id);
    }
  });
});

describe('target_power_mode values', () => {
  it('keeps the ids the EMS scripts and flows use, and adds self', () => {
    expect(TARGET_POWER_MODE_VALUES.map(v => v.id)).toEqual([
      'device',
      'self',
      'homey',
    ]);
    // 0.4.3: the names the owner chose.
    expect(TARGET_POWER_MODE_VALUES.map(v => v.title.nl)).toEqual([
      'Sunpura AI',
      'Zelfconsumptie',
      'Homey-besturing',
    ]);
  });

  it('asks for an update when a paired device has the 0.2.7 options', () => {
    expect(
      modeOptionsNeedUpdate({
        values: [
          {
            id: 'device',
            title: { en: 'Self-consumption (AI)', nl: 'Zelfconsumptie (AI)' },
          },
          {
            id: 'homey',
            title: { en: 'Homey control', nl: 'Homey-besturing' },
          },
        ],
      })
    ).toBe(true);
    expect(modeOptionsNeedUpdate({})).toBe(true);
    expect(modeOptionsNeedUpdate(null)).toBe(true);
  });

  it('leaves current options alone', () => {
    expect(
      modeOptionsNeedUpdate({ values: TARGET_POWER_MODE_VALUES.map(v => v) })
    ).toBe(false);
  });
});
