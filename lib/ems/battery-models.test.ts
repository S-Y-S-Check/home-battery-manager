import { describe, expect, it } from 'vitest';
import {
  BATTERY_MODELS,
  OTHER_MODEL,
  batteryModelName,
  batteryModelView,
  capacityOptions,
  guessModels,
  modelById,
  powerProposal,
  readBatteryModel,
  unitsFor,
} from './battery-models';
import { SETTING_DEFS } from './plan-settings';

const m = (id: string) => {
  const x = modelById(id);
  if (!x) throw new Error('no model ' + id);
  return x;
};

describe('battery models (0.5.7)', () => {
  it('offers the six Sunpura models, each id once', () => {
    expect(BATTERY_MODELS.map(x => x.name)).toEqual([
      'S2400',
      'S2400 AC',
      'S4800',
      'U6000',
      'U6000 AC Pro',
      'U8000 AC',
    ]);
    expect(new Set(BATTERY_MODELS.map(x => x.id)).size).toBe(6);
  });

  it('keeps every figure inside what the settings accept', () => {
    const def = (id: string) => SETTING_DEFS.find(d => d.id === id)!;
    for (const x of BATTERY_MODELS) {
      for (const o of capacityOptions(x)) {
        expect(o.kwh).toBeGreaterThanOrEqual(def('capKwh').min!);
        expect(o.kwh).toBeLessThanOrEqual(def('capKwh').max!);
      }
      if (x.chargeW !== null) {
        expect(x.chargeW).toBeGreaterThanOrEqual(def('chargeW').min!);
        expect(x.chargeW).toBeLessThanOrEqual(def('chargeW').max!);
      }
      if (x.dischargeW !== null) {
        expect(x.dischargeW).toBeGreaterThanOrEqual(def('dischargeW').min!);
        expect(x.dischargeW).toBeLessThanOrEqual(def('dischargeW').max!);
      }
      if (x.maxUnits !== null && x.maxKwh !== null)
        expect(x.maxUnits * x.unitKwh).toBeCloseTo(x.maxKwh, 6);
    }
  });

  it('gives the stack sizes the maker states, else one unit', () => {
    expect(capacityOptions(m('S2400')).map(o => o.kwh)).toEqual([
      2.4, 4.8, 7.2, 9.6,
    ]);
    expect(capacityOptions(m('S4800')).map(o => o.kwh)).toEqual([
      4.8, 9.6, 14.4,
    ]);
    // 0.7.2: the manual gives the S2400 AC the four modules of the S2400.
    expect(capacityOptions(m('S2400AC'))).toEqual(capacityOptions(m('S2400')));
    expect(capacityOptions(m('U6000'))).toEqual([{ units: 1, kwh: 6 }]);
    expect(capacityOptions(m('U8000AC'))).toEqual([{ units: 1, kwh: 8 }]);
  });

  it('reads the stored choice and refuses anything else', () => {
    expect(readBatteryModel('S4800')).toBe('S4800');
    expect(readBatteryModel(OTHER_MODEL)).toBe(OTHER_MODEL);
    for (const bad of [undefined, null, '', 's4800', 'S9999', 7, {}])
      expect(readBatteryModel(bad)).toBeNull();
    expect(batteryModelName('U6000ACPRO')).toBe('U6000 AC Pro');
    expect(batteryModelName(OTHER_MODEL)).toBeNull();
    expect(batteryModelName(undefined)).toBeNull();
  });

  it('counts whole units only within what is stated', () => {
    expect(unitsFor(m('S2400'), 7.2)).toBe(3);
    expect(unitsFor(m('S2400'), 12)).toBeNull(); // five do not stack
    expect(unitsFor(m('S2400'), 5)).toBeNull();
    expect(unitsFor(m('S2400AC'), 7.2)).toBe(3);
    expect(unitsFor(m('S2400AC'), 12)).toBeNull();
    expect(unitsFor(m('U6000'), 12)).toBe(2); // within 24 kWh
    expect(unitsFor(m('U6000'), 30)).toBeNull();
    expect(unitsFor(m('U8000AC'), 8)).toBe(1);
    expect(unitsFor(m('U8000AC'), 16)).toBeNull(); // no stacking figure
    expect(unitsFor(m('S2400'), 0)).toBeNull();
    expect(unitsFor(m('S2400'), NaN)).toBeNull();
  });

  it('suggests a model from the capacity, the default first as a S2400', () => {
    const def = SETTING_DEFS.find(d => d.id === 'capKwh')!.def;
    expect(guessModels(def)[0]).toBe('S2400');
    expect(guessModels(4.8)).toEqual(['S2400', 'S4800']);
    expect(guessModels(14.4)).toEqual(['S4800']);
    expect(guessModels(8)).toEqual(['U8000AC']);
    expect(guessModels(6)).toEqual(['U6000', 'U6000ACPRO']);
    expect(guessModels(5)).toEqual([]);
    expect(guessModels('7.2')).toEqual([]);
  });

  // 0.7.2: the S2400 AC got its four modules. What a capacity says to an
  // install that never chose is, for every capacity, what 0.7.1 said (run
  // with its code): nobody becomes another model by an update.
  it('every capacity says the same about the model as in 0.7.1', () => {
    const then: Record<string, string[]> = {
      '2.4': ['S2400', 'S2400AC'],
      '4.8': ['S2400', 'S4800'],
      '6': ['U6000', 'U6000ACPRO'],
      '7.2': ['S2400'],
      '8': ['U8000AC'],
      '9.6': ['S2400', 'S4800'],
      '12': ['U6000', 'U6000ACPRO'],
      '14.4': ['S4800'],
      '18': ['U6000', 'U6000ACPRO'],
      '24': ['U6000', 'U6000ACPRO'],
    };
    for (let i = 1; i <= 1000; i++) {
      const kwh = String(i / 10);
      expect(guessModels(Number(kwh)), kwh).toEqual(then[kwh] ?? []);
    }
  });

  it('proposes only the powers that differ, and none that are unknown', () => {
    expect(
      powerProposal(m('S2400'), { chargeW: 2400, dischargeW: 800 })
    ).toEqual({});
    expect(
      powerProposal(m('S2400'), { chargeW: 2400, dischargeW: 1100 })
    ).toEqual({ dischargeW: 800 });
    expect(
      powerProposal(m('U8000AC'), { chargeW: 2400, dischargeW: 800 })
    ).toEqual({ chargeW: 3680 });
    // The S2400 AC page names no discharge power: nothing to propose.
    expect(
      powerProposal(m('S2400AC'), { chargeW: 1000, dischargeW: 1100 })
    ).toEqual({ chargeW: 2400 });
  });

  it('answers the page: the choice, or a suggestion without one', () => {
    const none = batteryModelView(undefined, 7.2);
    expect(none.model).toBeNull();
    expect(none.modelGuess[0]).toBe('S2400');
    expect(none.models).toBe(BATTERY_MODELS);
    const chosen = batteryModelView('S4800', 7.2);
    expect(chosen.model).toBe('S4800');
    expect(chosen.modelGuess).toEqual([]);
  });
});
