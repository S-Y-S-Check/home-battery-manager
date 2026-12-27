import { describe, expect, it } from 'vitest';
import { planMinSoc, planSetpoint, planWorkMode } from './control';
import {
  allThere,
  compareNamed,
  compareRegisters,
  namesOf,
  sameByName,
  slotMeaning,
  verifiedOf,
} from './named-check';

/**
 * 0.6.7: what the battery gives back by name against what the app wrote. The
 * answers here are those of a S2400 on 22-12-2026: after charging at 2000 W
 * the slot reads "1,0:0,23:59,-2000,0,6,100,10", without a command
 * "0,0:0,0:0,0,0,0,100,10".
 */

const payload = (targetPowerW: number): Record<string, string> =>
  planSetpoint({
    targetPowerW,
    brand: 'sunpura',
    limits: { maxChargeW: 2400, maxDischargeW: 2400 },
    hasStorageList: true,
    minSoc: 10,
    maxSoc: 100,
  }).payload;

const HOMEY = {
  EnergyManagement: '1',
  ScheduledModeEnabled: '1',
  AIEnabled: '0',
  MeterEnabled: '0',
};
const OFF = '0,0:0,0:0,0,0,0,100,10';

const matches = (
  expected: Record<string, string>,
  fields: Record<string, unknown>
): Record<string, boolean | null> =>
  Object.fromEntries(
    compareNamed(expected, fields).map(e => [e.register, e.match])
  );

describe('an order without an answer (0.7.1)', () => {
  const self = planWorkMode('self_consumption_local', 'sunpura');

  it('is there when all that has a name was read, as asked', () => {
    const written = payload(2000);
    const good = {
      ...HOMEY,
      PowerControlPeriod1: '1,0:0,23:59,-2000,0,6,100,10',
    };
    expect(allThere(compareNamed(written, good))).toBe(true);
    for (const name of Object.keys(good)) {
      const { [name as keyof typeof good]: _gone, ...less } = good;
      expect(allThere(compareNamed(written, less))).toBe(false);
    }
    expect(allThere(compareNamed(written, { ...good, AIEnabled: '1' }))).toBe(
      false
    );
    expect(allThere(compareNamed(planMinSoc(20), good))).toBe(false);
    expect(allThere(null)).toBe(false);
  });

  it('says nothing when the battery read back the same before it', () => {
    const now = payload(2000);
    expect(sameByName(now, { ...now, 3020: '3', 3039: '1000' })).toBe(true);
    expect(sameByName(now, payload(1999))).toBe(false);
    expect(sameByName(now, payload(-2000))).toBe(false);
    // Waiting and self-consumption have the same empty slot.
    expect(sameByName(payload(0), self)).toBe(false);
    expect(sameByName(self, self)).toBe(true);
    expect(sameByName(planWorkMode('custom', 'sunpura'), now)).toBe(false);
  });
});

describe('compareNamed', () => {
  it('charging at 2000 W, as the battery gives it back', () => {
    const written = payload(2000);
    // Eleven values go out, eight come back: the text never matches.
    expect(written['3003']).toBe('1,00:00,23:59,-2000,0,6,5,0,0,100,10');
    expect(
      matches(written, {
        ...HOMEY,
        PowerControlPeriod1: '1,0:0,23:59,-2000,0,6,100,10',
      })
    ).toEqual({
      '3000': true,
      '3003': true,
      // No names for these two.
      '3020': null,
      '3039': null,
      '3021': true,
      '3022': true,
      '3030': true,
    });
  });

  it.each([
    ['another power', '1,0:0,23:59,-1500,0,6,100,10'],
    ['the other direction', '1,0:0,23:59,2000,0,6,100,10'],
    ['other hours', '1,0:0,12:0,-2000,0,6,100,10'],
    ['another level to charge up to', '1,0:0,23:59,-2000,0,6,90,10'],
    ['another level to discharge down to', '1,0:0,23:59,-2000,0,6,100,11'],
    ['off', OFF],
  ])('%s is no match', (_what, slot) => {
    expect(
      matches(payload(2000), { ...HOMEY, PowerControlPeriod1: slot })['3003']
    ).toBe(false);
  });

  it('a switch that is the other way is no match', () => {
    const found = matches(payload(-800), {
      ...HOMEY,
      AIEnabled: 1,
      MeterEnabled: true,
      PowerControlPeriod1: '1,0:0,23:59,800,0,6,100,10',
    });
    expect(found).toMatchObject({
      '3003': true,
      '3021': false,
      '3022': false,
      '3030': true,
    });
  });

  it('0 W and self-consumption: a slot that is off, whatever it still holds', () => {
    for (const slot of [OFF, '0,0:0,23:59,-2000,0,6,90,20']) {
      const fields = { ...HOMEY, PowerControlPeriod1: slot };
      expect(matches(payload(0), fields)['3003']).toBe(true);
      expect(
        matches(planWorkMode('self_consumption_local', 'sunpura'), {
          ...fields,
          ScheduledModeEnabled: 0,
          MeterEnabled: 1,
        })
      ).toEqual({
        '3000': true,
        '3003': true,
        '3020': null,
        '3021': true,
        '3022': true,
        '3030': true,
      });
    }
  });

  it('what is not there or does not read as a value is unknown, never wrong', () => {
    for (const odd of [undefined, null, '', '…', 'x', {}, [], NaN]) {
      expect(
        matches(payload(2000), { AIEnabled: odd, PowerControlPeriod1: odd })
      ).toMatchObject({ '3003': null, '3021': null, '3000': null });
    }
  });
});

describe('namesOf', () => {
  it('asks only names, in the command of the write', () => {
    expect(namesOf(payload(2000))).toEqual([
      'EnergyManagement',
      'PowerControlPeriod1',
      'AIEnabled',
      'MeterEnabled',
      'ScheduledModeEnabled',
    ]);
    // A charge limit has no name: there is nothing to ask.
    expect(namesOf(planMinSoc(20))).toEqual([]);
  });
});

describe('compareRegisters', () => {
  it('judges the slot by its meaning as well', () => {
    const written = payload(2000);
    expect(verifiedOf(compareRegisters(written, written))).toBe(true);
    const other = { ...written, '3003': payload(1500)['3003'] };
    expect(verifiedOf(compareRegisters(written, other))).toBe(false);
  });
});

describe('slotMeaning', () => {
  it('reads eleven and eight values alike, + = charge', () => {
    const meaning = {
      on: true,
      watts: 2000,
      times: '00:00-23:59',
      chargeTo: 100,
      dischargeTo: 10,
    };
    expect(slotMeaning('1,00:00,23:59,-2000,0,6,5,0,0,100,10')).toEqual(
      meaning
    );
    expect(slotMeaning('1,0:0,23:59,-2000,0,6,100,10')).toEqual(meaning);
  });

  it('is null for what is no slot', () => {
    for (const raw of ['', '1', '1,2', '1,0:0,23:59,-2000,0,6,100', 7, null]) {
      expect(slotMeaning(raw)).toBeNull();
    }
  });
});

describe('verifiedOf', () => {
  const entry = (match: boolean | null) => ({
    register: '3000',
    expected: '1',
    actual: '1',
    match,
  });

  it('one difference is a difference, only unknown is unknown', () => {
    expect(verifiedOf([entry(true), entry(false), entry(null)])).toBe(false);
    expect(verifiedOf([entry(true), entry(null)])).toBe(true);
    expect(verifiedOf([entry(null)])).toBeNull();
    expect(verifiedOf([])).toBeNull();
    expect(verifiedOf(null)).toBeNull();
  });
});
