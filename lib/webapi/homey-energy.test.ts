import { describe, expect, it } from 'vitest';
import {
  compileFormula,
  energyQuarterPrices,
  importPrice,
  MAX_QUARTERS,
  parseEnergyPrices,
  readUserCosts,
} from './homey-energy';

const Q = 900_000;
// 06-12-2026 00:00 in Amsterdam = 05-12 23:00 UTC, as Homey's answer of
// that day on the owner's Homey (source probe 0.2.13).
const DAY0 = Date.parse('2026-12-05T23:00:00.000Z');

function day(
  from: number,
  n: number,
  minutes = 15,
  price = (i: number) => Math.round((0.2 + i / 1000) * 1e5) / 1e5
) {
  return {
    zoneId: '10YNL----------L',
    zoneName: 'NL',
    zoneVersion: '2025-06-26',
    zoneCountryKey: 'NL',
    priceIntervals: ['15', '60'],
    defaultPriceInterval: '60',
    priceInterval: String(minutes),
    periodStart: new Date(from).toISOString(),
    periodEnd: new Date(from + 86_400_000).toISOString(),
    priceUnit: 'EUR',
    measureUnit: 'kWh',
    interval: minutes,
    pricesPerInterval: Array.from({ length: n }, (_, i) => ({
      periodStart: new Date(from + i * minutes * 60_000).toISOString(),
      periodEnd: new Date(from + (i + 1) * minutes * 60_000).toISOString(),
      value: price(i),
    })),
  };
}

describe('parseEnergyPrices', () => {
  it('reads 96 quarters of a day as Homey gives them', () => {
    const d = parseEnergyPrices(day(DAY0, 96));
    expect(d.intervalMin).toBe(15);
    expect(d.slots).toHaveLength(96);
    expect(d.slots[0]).toEqual({ t: DAY0, lenMs: Q, spot: 0.2 });
    expect(d.slots[95]!.t).toBe(DAY0 + 95 * Q);
    expect(d.duplicates).toBe(0);
    expect(d.priceUnit).toBe('EUR');
    expect(d.measureUnit).toBe('kWh');
    expect(d.averageWithUserCosts).toBeNull();
  });

  it('drops a quarter that is listed twice (seen by PELS in a 15-min zone)', () => {
    const doc = day(DAY0, 4);
    doc.pricesPerInterval = [
      ...doc.pricesPerInterval,
      ...doc.pricesPerInterval.map(x => ({ ...x })),
    ];
    const d = parseEnergyPrices(doc);
    expect(d.slots).toHaveLength(4);
    expect(d.duplicates).toBe(4);
  });

  it('takes the first element of an array answer and sorts by start', () => {
    const doc = day(DAY0, 3);
    doc.pricesPerInterval.reverse();
    const d = parseEnergyPrices([doc]);
    expect(d.slots.map(s => s.t)).toEqual([DAY0, DAY0 + Q, DAY0 + 2 * Q]);
  });

  it('accepts a price given as text and hourly intervals', () => {
    const doc = day(DAY0, 24, 60);
    (doc.pricesPerInterval[0] as { value: unknown }).value = '0.25';
    const d = parseEnergyPrices(doc);
    expect(d.intervalMin).toBe(60);
    expect(d.slots[0]).toEqual({ t: DAY0, lenMs: 3_600_000, spot: 0.25 });
  });

  it('keeps the aggregate with the user costs as a check', () => {
    const doc = { ...day(DAY0, 4), averagePriceWithUserCosts: 0.4321 };
    expect(parseEnergyPrices(doc).averageWithUserCosts).toBe(0.4321);
  });

  it('names the fields it found when there is no numeric value', () => {
    const base = day(DAY0, 2);
    const doc = {
      ...base,
      pricesPerInterval: base.pricesPerInterval.map(x => ({
        periodStart: x.periodStart,
        periodEnd: x.periodEnd,
        price: x.value,
      })),
    };
    expect(() => parseEnergyPrices(doc)).toThrow(
      'Homey Energie: geen prijs per interval (velden: periodStart, periodEnd, price)'
    );
  });

  it('refuses an answer without a list, or an empty list', () => {
    expect(() => parseEnergyPrices({})).toThrow('geen lijst');
    expect(() => parseEnergyPrices(null)).toThrow('geen lijst');
    expect(() => parseEnergyPrices(day(DAY0, 0))).toThrow(
      'nog geen prijzen voor deze dag'
    );
  });

  it('refuses an interval it does not know', () => {
    expect(() => parseEnergyPrices(day(DAY0, 3, 30))).toThrow(
      'interval 30 min onbekend'
    );
  });
});

describe('compileFormula', () => {
  it("evaluates the owner's formula: (0.1081 + price) × 1.21 = price × 1.21 + 0.1308", () => {
    const f = compileFormula('{{ (0.1081 + [[price]]) * 1.21 }}');
    expect(f.text).toBe('(0.1081 + [[price]]) * 1.21');
    expect(f.vars).toEqual(['price']);
    const p = 0.2425;
    expect(f.apply({ price: p })).toBeCloseTo(p * 1.21 + 0.130801, 12);
  });

  it('follows the usual order of operations', () => {
    const v = (s: string) => compileFormula(s).apply({ price: 2 });
    expect(v('1 + 2 * 3')).toBe(7);
    expect(v('(1 + 2) * 3')).toBe(9);
    expect(v('10 - 4 - 3')).toBe(3);
    expect(v('12 / 3 / 2')).toBe(2);
    expect(v('2 ^ 3 ^ 2')).toBe(512);
    expect(v('-2 ^ 2')).toBe(-4);
    expect(v('2 ^ -1')).toBe(0.5);
    expect(v('-[[price]] + .5')).toBe(-1.5);
    expect(v('+3')).toBe(3);
    expect(v('[[price]]')).toBe(2);
  });

  it('refuses what it does not understand, with a reason', () => {
    expect(() => compileFormula('{{ }}')).toThrow('lege formule');
    expect(() => compileFormula('max(1, 2)')).toThrow('teken "m"');
    expect(() => compileFormula('1 +')).toThrow('te vroeg');
    expect(() => compileFormula('(1 + 2')).toThrow('")" ontbreekt');
    expect(() => compileFormula('1 2')).toThrow('te veel');
    expect(() => compileFormula('[[pri ce]]')).toThrow('onbekende waarde');
    expect(() => compileFormula('1 + )')).toThrow('onverwacht ")"');
  });

  it('never runs code from the formula', () => {
    expect(() =>
      compileFormula('process.exit(1)').apply({ price: 1 })
    ).toThrow();
    expect(() => compileFormula('[[constructor]]').apply({})).toThrow(
      'niet bekend'
    );
  });
});

describe('readUserCosts', () => {
  it("reads the formula Homey returned on the owner's Homey", () => {
    const f = readUserCosts({
      mathExpression: '{{ (0.1081 + [[price]]) * 1.21 }}',
      type: 'tariff_and_tax_math_expression',
    });
    expect(f?.apply({ price: 0.3 })).toBeCloseTo(0.493801, 12);
  });

  it('gives null when no formula is set', () => {
    expect(readUserCosts({ mathExpression: null })).toBeNull();
    expect(readUserCosts({})).toBeNull();
    expect(readUserCosts({ mathExpression: '  ' })).toBeNull();
    expect(readUserCosts(null)).toBeNull();
  });

  it('refuses a formula with another value than [[price]]', () => {
    expect(() =>
      readUserCosts({ mathExpression: '{{[[importPrice]] + 0}}' })
    ).toThrow('formule gebruikt [[importPrice]]');
    expect(() => readUserCosts({ mathExpression: 3 })).toThrow('geen tekst');
    expect(() => readUserCosts({ mathExpression: '1 / 0 * 0' })).toThrow(
      'geen getal'
    );
  });
});

describe('energyQuarterPrices', () => {
  const f = compileFormula('(0.1081 + [[price]]) * 1.21');

  it('starts at the current quarter and applies the formula', () => {
    const now = DAY0 + 45 * Q + 7 * 60_000; // 11:22 local
    const q = energyQuarterPrices([parseEnergyPrices(day(DAY0, 96))], f, now);
    expect(q.prices).toHaveLength(51); // 11:15 up to midnight
    expect(q.intervalMin).toBe(15);
    expect(q.spot[0]).toBe(0.245);
    expect(q.prices[0]).toBeCloseTo((0.1081 + 0.245) * 1.21, 12);
    expect(q.prices[0]).toBe(importPrice(0.245, f));
  });

  it('runs on into tomorrow and stops at a gap', () => {
    const today = parseEnergyPrices(day(DAY0, 96));
    const tomorrow = parseEnergyPrices(day(DAY0 + 86_400_000, 96));
    const now = DAY0 + 52 * Q; // 13:00 local
    expect(
      energyQuarterPrices([today, tomorrow], null, now).prices
    ).toHaveLength(44 + 96);
    const gap = parseEnergyPrices(day(DAY0 + 86_400_000 + Q, 95));
    expect(energyQuarterPrices([today, gap], null, now).prices).toHaveLength(
      44
    );
  });

  it('uses an hourly price for each of its quarters', () => {
    const d = parseEnergyPrices(
      day(DAY0, 24, 60, i => i / 10) // hour i costs i/10
    );
    const q = energyQuarterPrices([d], null, DAY0 + 2 * Q);
    expect(q.intervalMin).toBe(60);
    expect(q.spot.slice(0, 6)).toEqual([0, 0, 0.1, 0.1, 0.1, 0.1]);
    expect(q.prices).toHaveLength(94);
  });

  it('gives nothing before the first price and caps at two days', () => {
    const d = parseEnergyPrices(day(DAY0, 96));
    expect(energyQuarterPrices([d], null, DAY0 - Q).prices).toEqual([]);
    const many = [0, 1, 2].map(k =>
      parseEnergyPrices(day(DAY0 + k * 86_400_000, 96))
    );
    expect(energyQuarterPrices(many, null, DAY0).prices).toHaveLength(
      MAX_QUARTERS
    );
  });

  it('ignores the same quarter given by two days', () => {
    const a = parseEnergyPrices(day(DAY0, 8));
    const b = parseEnergyPrices(day(DAY0 + 4 * Q, 8));
    expect(energyQuarterPrices([a, b], null, DAY0).prices).toHaveLength(12);
  });
});
