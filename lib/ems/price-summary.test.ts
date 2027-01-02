import { describe, expect, it } from 'vitest';
import { compileFormula, type EnergyDay } from '../webapi/homey-energy';
import {
  formulaLine,
  pricesAt,
  priceSummary,
  type PriceSummary,
} from './price-summary';
import { quarterPrices } from './quick';

/**
 * 0.6.9: "Prijs nu" stood still between two plan runs: for good while the app
 * is off, and with yesterday as "tomorrow" after midnight.
 */
const AMS = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(iso + '+01:00');
const day = (date: string, minutes: number, up: number): EnergyDay =>
  ({
    intervalMin: minutes,
    slots: Array.from({ length: 1440 / minutes }, (_, k) => ({
      t: at(`${date}T00:00`) + k * minutes * 60_000,
      lenMs: minutes * 60_000,
      spot: ((k * 7) % 24) / 100 + up,
    })),
  }) as EnergyDay;

describe('pricesAt', () => {
  it.each([15, 60])(
    'at any moment the same as a fresh reading (%i minutes)',
    minutes => {
      const days = [
        day('2026-12-22', minutes, 0),
        day('2026-12-23', minutes, 0.05),
      ];
      const old = priceSummary(days, null, at('2026-12-22T00:02'), AMS);
      for (let m = 0; m < 2 * 1440; m += 7) {
        const now = at('2026-12-22T00:00') + m * 60_000;
        const fresh = priceSummary(days, null, now, AMS);
        const got = pricesAt(old, now)!;
        expect(got.now).toEqual(fresh.now);
        expect(got.days.map(d => d.date)).toEqual(
          m < 1440 ? ['2026-12-22', '2026-12-23'] : ['2026-12-23']
        );
      }
    }
  );

  it('today per hour and tomorrow kept per quarter: each at its own time', () => {
    const hours = day('2026-12-22', 60, 0);
    const kept = {
      ...day('2026-12-23', 15, 0.05),
      slots: day('2026-12-23', 60, 0.05).slots.flatMap(s =>
        [0, 1, 2, 3].map(i => ({ ...s, t: s.t + i * 9e5, lenMs: 9e5 }))
      ),
    };
    const from = at('2026-12-22T00:00');
    const mixed = priceSummary([hours, kept], null, from, AMS);
    const hourly = priceSummary(
      [hours, day('2026-12-23', 60, 0.05)],
      null,
      from,
      AMS
    );
    expect(mixed).toMatchObject({ intervalMin: 15, hourly: 1 });
    expect(mixed.days.map(d => d.n)).toEqual([96, 96]);
    expect(hourly.hourly).toBeUndefined();
    for (let m = 0; m < 2 * 1440; m += 13) {
      const now = from + m * 60_000;
      expect(pricesAt(mixed, now)!.now!.price).toBe(
        pricesAt(hourly, now)!.now!.price
      );
    }
    // What "Laad vannacht" and the charge of an empty battery go by.
    const list = (prices: PriceSummary) =>
      quarterPrices({ prices, plan: null });
    expect(list(mixed)).toEqual(list(hourly));
    expect(list(mixed)).toHaveLength(192);
  });

  it('a day with a hole: no price at the wrong time', () => {
    const whole = day('2026-12-22', 15, 0);
    const hole = { ...whole, slots: whole.slots.filter((_s, k) => k !== 15) };
    const from = at('2026-12-22T00:00');
    const p = priceSummary([hole], null, from, AMS);
    const all = priceSummary([whole], null, from, AMS);
    expect(all.days[0]!.at).toBeUndefined();
    for (let k = 0; k < 96; k++) {
      const now = from + k * 9e5 + 60_000;
      const got = pricesAt(p, now)!.now?.price;
      expect(got).toBe(k === 15 ? undefined : pricesAt(all, now)!.now!.price);
    }
    expect(quarterPrices({ prices: p, plan: null })).toEqual(
      quarterPrices({ prices: all, plan: null }).filter((_x, k) => k !== 15)
    );
  });

  it('0.7.0: today stays until midnight, also when its last hours have no price', () => {
    // Homey gave no price for 22:00 to 24:00: at 22:30 the whole of today was
    // gone, and tomorrow stood in its place.
    const whole = day('2026-12-22', 15, 0);
    const days = [
      { ...whole, slots: whole.slots.slice(0, 88) },
      day('2026-12-23', 15, 0.05),
    ];
    const old = priceSummary(days, null, at('2026-12-22T10:00'), AMS);
    const dates = (iso: string, p = old) =>
      pricesAt(p, at(iso), AMS)?.days.map(d => d.date);
    expect(dates('2026-12-22T21:59')).toEqual(['2026-12-22', '2026-12-23']);
    expect(dates('2026-12-22T22:30')).toEqual(['2026-12-22', '2026-12-23']);
    expect(pricesAt(old, at('2026-12-22T22:30'), AMS)!.now).toBeNull();
    expect(dates('2026-12-23T00:00')).toEqual(['2026-12-23']);
    // Tomorrow not known yet: the same.
    const only = priceSummary(
      days.slice(0, 1),
      null,
      at('2026-12-22T10:00'),
      AMS
    );
    expect(dates('2026-12-22T23:59', only)).toEqual(['2026-12-22']);
    expect(dates('2026-12-23T00:00', only)).toBeUndefined();
  });

  it('nothing left, or nothing known: null; what it got stays as it was', () => {
    const p = priceSummary(
      [day('2026-12-22', 15, 0)],
      null,
      at('2026-12-22T10:00'),
      AMS
    );
    const copy = JSON.stringify(p);
    expect(pricesAt(p, at('2026-12-22T23:59'))).not.toBeNull();
    expect(pricesAt(p, at('2026-12-23T00:00'))).toBeNull();
    expect(pricesAt(null, 0)).toBeNull();
    expect(pricesAt(undefined, 0)).toBeNull();
    expect(JSON.stringify(p)).toBe(copy);
  });
});

// 0.7.7: the owner wrote the price first and was told that it was wrong.
describe('what the formula of Homey Energie does, however it is written', () => {
  const line = (text: string) => formulaLine(compileFormula(text));
  const RIGHT = { fix: 0.1045, times: 1.21 };

  it.each([
    '{{ ([[price]]+ 0.1045) * 1.21 }}', // as the owner has it
    '{{ (0.1045 + [[price]]) * 1.21 }}', // as the app writes it
    '{{ 1.21 * ([[price]] + 0.1045) }}',
    '{{ [[price]] * 1.21 + 0.126445 }}',
    '{{ ([[price]] + 0.08802 + 0.01648) * 1.21 }}',
  ])('%s', text => {
    expect(line(text)).toEqual(RIGHT);
  });

  it('another amount or another VAT is something else', () => {
    expect(line('([[price]] + 0.1081) * 1.21')).toEqual({
      fix: 0.1081,
      times: 1.21,
    });
    expect(line('([[price]] + 0.1045) * 1.09')!.times).toBe(1.09);
  });

  it('what is no straight line of the market price says nothing', () => {
    expect(formulaLine(null)).toBeNull();
    expect(line('0.25')).toBeNull();
    expect(line('[[price]] * [[price]]')).toBeNull();
    expect(line('0.1 - [[price]]')).toBeNull();
  });
});
