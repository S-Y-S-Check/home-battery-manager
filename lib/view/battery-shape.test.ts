import { describe, expect, it } from 'vitest';
import {
  BATTERY_MODELS,
  capacityOptions,
  OTHER_MODEL,
} from '../ems/battery-models';
import { batteryShape } from './battery-shape';

const of = (model: unknown, capKwh: number | null) => {
  const s = batteryShape({ model, capKwh });
  return s.model === null ? null : `${s.name} ${s.units}`;
};

describe('which battery to draw, and how many modules', () => {
  it('the capacity of the user in modules of his model', () => {
    expect(of('S2400', 7.2)).toBe('S2400 3');
    expect(of('S2400', 9.6)).toBe('S2400 4');
    expect(of('S2400AC', 7.2)).toBe('S2400 AC 3');
    expect(of('S4800', 14.4)).toBe('S4800 3');
    expect(of('U6000', 24)).toBe('U6000 4');
    expect(of('U6000ACPRO', 6)).toBe('U6000 AC Pro 1');
    expect(batteryShape({ model: 'S2400', capKwh: 7.2 })).toEqual({
      model: 'S2400',
      name: 'S2400',
      units: 3,
    });
  });

  it('every number of modules the page offers can be drawn', () => {
    for (const m of BATTERY_MODELS)
      for (const o of capacityOptions(m))
        expect(of(m.id, o.kwh), m.id).toBe(`${m.name} ${o.units}`);
  });

  it('one closed cabinet is one, with any capacity', () => {
    for (const cap of [null, 8, 16])
      expect(of('U8000AC', cap)).toBe('U8000 AC 1');
  });

  it('never a guess: no model, another brand, a number that does not fit', () => {
    for (const model of [null, undefined, OTHER_MODEL, 'S9999'])
      expect(of(model, 7.2), String(model)).toBeNull();
    for (const cap of [null, 0, 7, 12, Number.NaN])
      expect(of('S2400', cap), String(cap)).toBeNull();
    expect(of('U6000', 30)).toBeNull();
  });
});
