import { describe, expect, it } from 'vitest';
import { mayOrderAgain, orderAgainText, tileOrder } from './order-again';

const SELF = { kind: 'self', mode: 'self' } as const;
const CHARGE = { kind: 'power', watts: 2400 } as const;
const HOLD = { kind: 'power', watts: 0 } as const;

describe('tileOrder', () => {
  const of = (m: string | null, w: number | null): unknown =>
    tileOrder({ mode: () => m, targetPower: () => w });
  it('what the tile shows', () => {
    expect(of('self', 1500)).toEqual(SELF);
    expect(of('device', 0)).toEqual({ kind: 'self', mode: 'device' });
    expect(of('homey', -800)).toEqual({ kind: 'power', watts: -800 });
    expect(of('homey', null)).toEqual(HOLD);
    expect(of(null, 5)).toBeNull();
    expect(of('else', 5)).toBeNull();
  });
});

describe('mayOrderAgain', () => {
  it('leaves an empty battery alone, except to charge', () => {
    for (const cmd of [SELF, HOLD, { kind: 'power', watts: -800 } as const]) {
      expect(mayOrderAgain(cmd, 14.9, 0)).toBe(false);
      expect(mayOrderAgain(cmd, 15, 0)).toBe(true);
    }
    expect(mayOrderAgain(CHARGE, 0, 0)).toBe(true);
  });

  it('waits while the battery charges itself to about 20 %', () => {
    expect(mayOrderAgain(SELF, 18, 2480)).toBe(false);
    expect(mayOrderAgain(CHARGE, 5, 2480)).toBe(false);
    expect(mayOrderAgain(SELF, 20, 4)).toBe(true);
    expect(mayOrderAgain(SELF, 22, 2480)).toBe(true);
    // A little sun is no charge of its own.
    expect(mayOrderAgain(CHARGE, 18, 250)).toBe(true);
    expect(mayOrderAgain(CHARGE, 60, 2480)).toBe(true);
  });

  it('nothing without a known charge', () => {
    expect(mayOrderAgain(CHARGE, null, 0)).toBe(false);
    expect(mayOrderAgain(SELF, NaN, 0)).toBe(false);
    expect(mayOrderAgain(SELF, 50, null)).toBe(true);
  });
});

it('says it in plain words, in both languages', () => {
  expect(orderAgainText(SELF, '17:10', 'nl')).toMatch(
    /17:10.* zijn eigen regeling stond uit.* opnieuw: zelf het huis helpen \(NOM\)\.$/
  );
  expect(orderAgainText(CHARGE, '17:10', 'en')).toMatch(
    /its own control was off.* again: charge from the grid at 2,400 W\.$/
  );
});
