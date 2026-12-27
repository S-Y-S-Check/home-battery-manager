import { describe, expect, it } from 'vitest';
import {
  chargeC,
  chargeCapsW,
  chargeCapW,
  dischargeC,
  dischargeCapsW,
  dischargeCapW,
  dischargeLeastW,
  packsOf,
  socBand,
} from './cell-map';

/** 0.5.5: Sunpura's table of the cells. */

describe('the bands of charge', () => {
  it('10 % each, 100 % in the last', () => {
    expect([0, 9.99, 10, 99.9, 100].map(socBand)).toEqual([0, 0, 1, 9, 9]);
    expect(socBand(-3)).toBe(0);
    expect(socBand(130)).toBe(9);
    expect(socBand(NaN)).toBe(0);
  });
});

describe('charging per cell temperature and charge', () => {
  it('5–10 °C from 30 % with 3 packs: 0,2C = 1 440 W', () => {
    for (const soc of [30, 45, 60, 89.9, 99.9, 100]) {
      expect(chargeC(7, soc)).toBe(0.2);
      expect(chargeCapW(7, soc, 3)).toBe(1440);
    }
    // Below 30 % more: 0,5C and 0,3C.
    expect(chargeCapW(7, 9.99, 3)).toBe(3600);
    expect(chargeCapW(7, 10, 3)).toBe(3600);
    expect(chargeCapW(7, 25, 3)).toBe(2160);
  });

  it('every edge of a temperature band belongs to the warmer band', () => {
    // [edge °C, C just below it, C at it], at 50 % charged.
    const edges: Array<[number, number, number]> = [
      [-20, 0, 0.01],
      [-15, 0.01, 0.03],
      [-10, 0.03, 0.1],
      [-5, 0.1, 0.1],
      [0, 0.1, 0.2],
      [5, 0.2, 0.2],
      [10, 0.2, 0.5],
      [15, 0.5, 0.7],
      [20, 0.7, 1],
      [25, 1, 1],
      [30, 1, 1],
      [35, 1, 1],
      [40, 1, 1],
      [45, 1, 0.5],
      [50, 0.5, 0.5],
      [55, 0.5, 0.5],
      [60, 0.5, 0],
    ];
    for (const [edge, below, at] of edges) {
      expect([edge, chargeC(edge - 0.01, 50)]).toEqual([edge, below]);
      expect([edge, chargeC(edge, 50)]).toEqual([edge, at]);
    }
    expect(chargeC(14.99, 85)).toBe(0.3);
    expect(chargeC(15, 85)).toBe(0.5);
  });

  it('outside the table: 0 (the safe side)', () => {
    expect(chargeC(-20, 0)).toBe(0.05);
    expect(chargeC(-20.01, 0)).toBe(0);
    expect(chargeC(59.99, 50)).toBe(0.5);
    expect(chargeC(60, 50)).toBe(0);
    expect(chargeC(NaN, 50)).toBe(0);
    expect(chargeCapW(-25, 50, 3)).toBe(0);
    expect(chargeCapsW(65, 3)).toEqual(Array(10).fill(0));
  });

  it('per 10 % of charge as one list', () => {
    expect(chargeCapsW(2, 3)).toEqual([
      2160, 2160, 1440, 1440, 1440, 1440, 1440, 1440, 1440, 720,
    ]);
    expect(chargeCapsW(22, 1)).toEqual(Array(10).fill(2400));
  });
});

describe('discharging per cell temperature and charge', () => {
  it('every edge of a temperature band belongs to the warmer band', () => {
    const at50 = [-30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35]
      .concat([40, 45, 50, 55, 60])
      .map(c => [c, dischargeC(c - 0.01, 50), dischargeC(c, 50)]);
    expect(at50).toEqual([
      [-30, 0, 0.5],
      [-25, 0.5, 0.5],
      [-20, 0.5, 0.5],
      [-15, 0.5, 0.5],
      [-10, 0.5, 0.5],
      [-5, 0.5, 0.5],
      [0, 0.5, 1],
      [5, 1, 1],
      [10, 1, 1],
      [15, 1, 1],
      [20, 1, 2],
      [25, 2, 2],
      [30, 2, 2],
      [35, 2, 1],
      [40, 1, 1],
      [45, 1, 0.5],
      [50, 0.5, 0.5],
      [55, 0.5, 0.5],
      [60, 0.5, 0],
    ]);
  });

  it('0,5C below 0 °C, 1C above, 2C when warm and fuller', () => {
    expect(dischargeC(-0.01, 50)).toBe(0.5);
    expect(dischargeC(0, 50)).toBe(1);
    expect(dischargeC(-30, 0)).toBe(0.5);
    expect(dischargeC(-30.01, 50)).toBe(0);
    expect(dischargeC(60, 50)).toBe(0);
    expect(dischargeC(22, 39.9)).toBe(1);
    expect(dischargeC(22, 40)).toBe(2);
    expect(dischargeC(30, 49.9)).toBe(1);
    expect(dischargeC(30, 50)).toBe(2);
    expect(dischargeC(35, 30)).toBe(0.5);
    expect(dischargeCapW(-5, 50, 3)).toBe(3600);
    expect(dischargeCapW(-5, 50, 1)).toBe(1200);
    expect(dischargeCapsW(40, 1)).toEqual([
      1200, 1200, 1200, 1200, 1200, 2400, 2400, 2400, 2400, 2400,
    ]);
  });

  it('the least below 20 °C: 0,5C of all packs', () => {
    expect(dischargeLeastW(20, 3)).toBe(3600);
    expect(dischargeLeastW(20, 1)).toBe(1200);
    expect(dischargeLeastW(-30, 3)).toBe(Infinity);
  });
});

describe('the packs', () => {
  it('capacity / 2,4 kWh, rounded, at least 1', () => {
    expect(packsOf(7.2)).toBe(3);
    expect(packsOf(4.8)).toBe(2);
    expect(packsOf(2.4)).toBe(1);
    expect(packsOf(6)).toBe(3); // 2,5 rounds up
    expect(packsOf(5.9)).toBe(2);
    expect(packsOf(0.5)).toBe(1);
    expect(packsOf(NaN)).toBe(1);
    expect(chargeCapW(7, 50, 0)).toBe(480); // at least one
  });
});
