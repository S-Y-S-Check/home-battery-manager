import { describe, expect, it } from 'vitest';
import {
  minSocTooLow,
  PROTECT_BACK_PCT,
  PROTECT_END_PCT,
  PROTECT_MAX_MS,
  PROTECT_SOC,
  protectOver,
  protectStep,
  type ProtectCharge,
} from './protect';

/**
 * 0.5.5 (the maker, 18-12): below 8 % the battery charges from the grid by
 * itself. Begins below 8 % while it charges, lasts until the charge ends.
 */

const T = Date.parse('2026-12-19T05:00:00Z');
const MIN = 60_000;

describe('protectStep', () => {
  it('begins when the battery charges below 8 %', () => {
    expect(protectStep(null, { nowMs: T, soc: 7, socketW: 1450 })).toEqual({
      since: T,
      soc: 7,
    });
    expect(PROTECT_SOC).toBe(8);
  });

  it('not at 8 % or more, nor at stand-by, nor without a reading', () => {
    expect(protectStep(null, { nowMs: T, soc: 8, socketW: 1450 })).toBeNull();
    expect(protectStep(null, { nowMs: T, soc: 7, socketW: 38 })).toBeNull();
    expect(protectStep(null, { nowMs: T, soc: 7, socketW: -300 })).toBeNull();
    expect(protectStep(null, { nowMs: T, soc: null, socketW: 900 })).toBeNull();
    expect(protectStep(null, { nowMs: T, soc: 7, socketW: null })).toBeNull();
    expect(protectStep(null, { nowMs: T, soc: NaN, socketW: 900 })).toBeNull();
  });

  it('storing the sun is no charge from the grid', () => {
    const at = (p1W: number | null) =>
      protectStep(null, { nowMs: T, soc: 3, socketW: 317, p1W });
    expect(at(0)).toBeNull();
    expect(at(-250)).toBeNull();
    expect(at(700)).not.toBeNull();
    // No meter: as before.
    expect(at(null)).not.toBeNull();
  });

  it('lasts until the charge ends, also once the charge is past 8 %', () => {
    let p: ProtectCharge | null = null;
    p = protectStep(p, { nowMs: T, soc: 7, socketW: 1450 });
    p = protectStep(p, { nowMs: T + 5 * MIN, soc: 9, socketW: 1400 });
    p = protectStep(p, { nowMs: T + 10 * MIN, soc: 12, socketW: 1300 });
    expect(p).toEqual({ since: T, soc: 7 });
    p = protectStep(p, { nowMs: T + 15 * MIN, soc: 13, socketW: 36 });
    expect(p).toBeNull();
    // Charging again at 13 %: something else, not the protection.
    expect(
      protectStep(p, { nowMs: T + 20 * MIN, soc: 13, socketW: 1300 })
    ).toBeNull();
  });

  it("is the app's own charge while the app asks the battery to charge", () => {
    expect(
      protectStep(null, { nowMs: T, soc: 6, socketW: 1238, appW: 1200 })
    ).toBeNull();
    const p = { since: T, soc: 7 };
    expect(
      protectStep(p, { nowMs: T + MIN, soc: 7, socketW: 1238, appW: 1200 })
    ).toBeNull();
    // Hold (0 W) or discharge asked: the battery charges all the same.
    expect(
      protectStep(null, { nowMs: T, soc: 6, socketW: 1238, appW: 0 })
    ).not.toBeNull();
    expect(
      protectStep(null, { nowMs: T, soc: 6, socketW: 1238, appW: -800 })
    ).not.toBeNull();
  });

  it("ends at the latest after the app's own bound", () => {
    const p = { since: T, soc: 7 };
    expect(
      protectStep(p, { nowMs: T + PROTECT_MAX_MS - 1, soc: 14, socketW: 900 })
    ).toBe(p);
    expect(
      protectStep(p, { nowMs: T + PROTECT_MAX_MS, soc: 14, socketW: 900 })
    ).toBeNull();
    // A clock set back is no charge of minus minutes.
    expect(
      protectStep(p, { nowMs: T - MIN, soc: 14, socketW: 900 })
    ).toBeNull();
  });

  it("ends once the charge reaches the app's own end, without a pause", () => {
    // Review: another controller (Sunpura AI's off-peak charge) that
    // takes over seamlessly is no protection above it. 0.6.9: 21, as an
    // S2400 charges itself to 20 % after a power cut.
    expect(PROTECT_END_PCT).toBe(21);
    const p = { since: T, soc: 7 };
    expect(
      protectStep(p, { nowMs: T + 10 * MIN, soc: 20, socketW: 2400 })
    ).toBe(p);
    expect(
      protectStep(p, { nowMs: T + 12 * MIN, soc: 21, socketW: 2400 })
    ).toBeNull();
    expect(
      protectStep(p, { nowMs: T + 12 * MIN, soc: 43, socketW: 2400 })
    ).toBeNull();
    // An unknown charge does not end it; the time bound still does.
    expect(
      protectStep(p, { nowMs: T + 12 * MIN, soc: null, socketW: 2400 })
    ).toBe(p);
  });
});

describe('0.6.8 protectStep right after the battery was out of reach', () => {
  const b = { back: true, socketW: 2480, p1W: 2900, nowMs: T };

  it('begins also above 8 %, with an end of its own', () => {
    expect(PROTECT_BACK_PCT).toBe(25);
    const p = protectStep(null, { ...b, soc: 12 });
    expect(p).toEqual({ since: T, soc: 12, end: 25 });
    // It keeps that end once the battery is no longer just back.
    const later = { nowMs: T + 35 * MIN, socketW: 2480 };
    expect(protectStep(p, { ...later, soc: 24 })).toBe(p);
    expect(protectStep(p, { ...later, soc: 25 })).toBeNull();
  });

  it('one that was known before gets that end too', () => {
    const p = { since: T - 30 * MIN, soc: 2 };
    expect(protectStep(p, { ...b, soc: 22 })).toEqual({ ...p, end: 25 });
    expect(protectStep(p, { ...b, back: false, soc: 22 })).toBeNull();
  });

  it('not from 25 %, not the sun, not without the meter, not for the app', () => {
    expect(protectStep(null, { ...b, soc: 25 })).toBeNull();
    expect(protectStep(null, { ...b, soc: 12, p1W: 0 })).toBeNull();
    expect(protectStep(null, { ...b, soc: 12, p1W: null })).toBeNull();
    expect(protectStep(null, { ...b, soc: 7, p1W: null })).not.toBeNull();
    expect(protectStep(null, { ...b, soc: 12, appW: 2400 })).toBeNull();
    expect(protectStep(null, { ...b, soc: 12, back: false })).toBeNull();
  });
});

describe('protectOver', () => {
  const p = { since: T, soc: 7 };
  it('over in time, on a clock set back, or at 21 %', () => {
    expect(protectOver(p, T, 7)).toBe(false);
    expect(protectOver(p, T + PROTECT_MAX_MS - 1, 14)).toBe(false);
    expect(protectOver(p, T + PROTECT_MAX_MS, 14)).toBe(true);
    expect(protectOver(p, T - 1, 7)).toBe(true);
    expect(protectOver(p, NaN, 7)).toBe(true);
    expect(protectOver(p, T + MIN, 20)).toBe(false);
    expect(protectOver(p, T + MIN, 21)).toBe(true);
    expect(protectOver(p, T + MIN, null)).toBe(false);
  });
});

describe('minSocTooLow', () => {
  it('below 10 % the page warns', () => {
    expect(minSocTooLow(9)).toBe(true);
    expect(minSocTooLow(5)).toBe(true);
    expect(minSocTooLow(10)).toBe(false);
    expect(minSocTooLow(null)).toBe(false);
  });
});
