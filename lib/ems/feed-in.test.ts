import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import { compileFormula } from '../webapi/homey-energy';
import { exportRule } from './export-price';
import {
  exportWorth,
  FEED_IN_PRESETS,
  feedInUse,
  feedInValue,
  homeyFormula,
  readFeedIn,
  sunUp,
  type FeedInRule,
} from './feed-in';
import { readSoldDays, soldLookup } from './feed-in-sold';

const AMS = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(iso);
const rule = (id: string): FeedInRule =>
  FEED_IN_PRESETS.find(p => p.id === id)!.rule;

// A winter day and a summer day in 2027 (local = UTC + 1 and + 2).
const NOON = at('2027-01-15T11:00:00Z');
const NIGHT = at('2027-01-15T22:00:00Z');
const JUNE_NOON = at('2027-06-15T10:00:00Z');

describe('the sun in De Bilt (0.4.27)', () => {
  it('turns at sunrise and sunset, per quarter', () => {
    // 1 January: up ± 08:48, down ± 16:38 (local, UTC + 1).
    expect(sunUp(at('2027-01-01T07:30:00Z'))).toBe(false); // 08:30–08:45
    expect(sunUp(at('2027-01-01T07:45:00Z'))).toBe(true); // 08:45–09:00
    expect(sunUp(at('2027-01-01T15:30:00Z'))).toBe(true); // 16:30–16:45
    expect(sunUp(at('2027-01-01T15:45:00Z'))).toBe(false); // 16:45–17:00
    // 21 June: up ± 05:19, down ± 22:04 (UTC + 2); anywhere in the quarter.
    expect(sunUp(at('2027-06-21T03:00:00Z'))).toBe(false);
    expect(sunUp(at('2027-06-21T03:15:00Z'))).toBe(true);
    expect(sunUp(at('2027-06-21T03:29:59Z'))).toBe(true);
    expect(sunUp(at('2027-06-21T20:15:00Z'))).toBe(false);
  });
});

describe('the suppliers (0.4.27; looked up 15-12-2026)', () => {
  it('Zonneplan: (market + 0,0165) + 10 % by day, the market price at night', () => {
    const z = rule('zonneplan');
    expect(feedInValue(z, 0.1, NOON)).toBeCloseTo(0.12815, 6);
    expect(feedInValue(z, 0.1, NIGHT)).toBeCloseTo(0.1, 6);
    // Its own example (7,92 ct at 5,2 ct) needs the fee with VAT.
    const own = feedInUse({ supplier: 'zonneplan', overrides: { fee: 0.02 } })!;
    expect(feedInValue(own.rule, 0.052, NOON)).toBeCloseTo(0.0792, 6);
  });

  it('Zonneplan: above 7 500 kWh only the market price; unknown = below', () => {
    const z = rule('zonneplan');
    expect(feedInValue(z, 0.1, NOON, 7499)).toBeCloseTo(0.12815, 6);
    expect(feedInValue(z, 0.1, NOON, 7500)).toBeCloseTo(0.1, 6);
    expect(feedInValue(z, 0.1, NOON, null)).toBeCloseTo(0.12815, 6);
  });

  it('Zonneplan at a negative price: no 10 %, and the legal floor until 2030', () => {
    const z = rule('zonneplan');
    // −0,01 + 0,0165 is above 0: still 10 %.
    expect(feedInValue(z, -0.01, NOON)).toBeCloseTo(0.00715, 6);
    // −0,10 + 0,0165 = −0,0835; the floor is half of that.
    expect(feedInValue(z, -0.1, NOON)).toBeCloseTo(-0.04175, 6);
    expect(feedInValue({ ...z, floor: 'none' }, -0.1, NOON)).toBeCloseTo(
      -0.0835,
      6
    );
    // At night at € 0,01: half of 0,0265 is more than the market price.
    expect(feedInValue(z, 0.01, NIGHT)).toBeCloseTo(0.01325, 6);
    expect(
      feedInValue(z, 0.01, at('2029-12-31T22:45:00Z')) // the last quarter
    ).toBeCloseTo(0.01325, 6);
    expect(feedInValue(z, 0.01, at('2029-12-31T23:00:00Z'))).toBeCloseTo(
      0.01,
      6
    );
  });

  it('the bare market price: Tibber, ANWB, easyEnergy, Hegg, Quatt', () => {
    for (const id of ['tibber', 'anwb', 'easyenergy', 'hegg', 'quatt']) {
      expect(feedInValue(rule(id), 0.1, NOON)).toBe(0.1);
      expect(feedInValue(rule(id), -0.05, NIGHT)).toBe(-0.05);
    }
  });

  it('Vattenfall: the higher of the market price and half the bare price', () => {
    const v = rule('vattenfall');
    expect(feedInValue(v, 0.1, NOON)).toBe(0.1);
    expect(feedInValue(v, 0.002, NOON)).toBeCloseTo(0.0072, 6);
    // Its sales fee (now 0) would come off after the floor.
    expect(feedInValue({ ...v, salesFee: 0.01 }, 0.002, NOON)).toBeCloseTo(
      -0.0028,
      6
    );
  });

  it('Budget: 30 % over at most € 0,20, within the hours of the month', () => {
    const b = rule('budget');
    expect(feedInValue(b, 0.1, NOON)).toBeCloseTo(0.13, 6);
    expect(feedInValue(b, 0.3, NOON)).toBeCloseTo(0.36, 6);
    expect(feedInValue(b, -0.05, NOON)).toBe(-0.05);
    expect(feedInValue(b, 0.1, NOON, 5000)).toBe(0.1);
    // January 9–17, local time.
    expect(feedInValue(b, 0.1, at('2027-01-15T07:45:00Z'))).toBe(0.1);
    expect(feedInValue(b, 0.1, at('2027-01-15T08:00:00Z'))).toBeCloseTo(0.13);
    expect(feedInValue(b, 0.1, at('2027-01-15T15:45:00Z'))).toBeCloseTo(0.13);
    expect(feedInValue(b, 0.1, at('2027-01-15T16:00:00Z'))).toBe(0.1);
    // June 5–22: 05:00 local is 03:00 UTC.
    expect(feedInValue(b, 0.1, at('2027-06-15T03:00:00Z'))).toBeCloseTo(0.13);
  });

  it('Frank with Slim Terugleveren: + 0,0150 always, 15 % of the price by day', () => {
    const f = rule('frank');
    expect(feedInValue(f, 0.1, JUNE_NOON)).toBeCloseTo(0.13, 6);
    expect(feedInValue(f, 0.1, NIGHT)).toBeCloseTo(0.115, 6);
    // The 15 % goes over the market price alone: not below 0.
    expect(feedInValue(f, -0.01, JUNE_NOON)).toBeCloseTo(0.005, 6);
    // Above 7,500 kWh only the bonus stops; at Zonneplan all of it does.
    expect(feedInValue(f, 0.1, JUNE_NOON, 4000)).toBeCloseTo(0.13, 6);
    expect(feedInValue(f, 0.1, JUNE_NOON, 8000)).toBeCloseTo(0.115, 6);
    expect(feedInValue(f, 0.1, NIGHT, 8000)).toBeCloseTo(0.115, 6);
    expect(feedInValue(rule('zonneplan'), 0.1, JUNE_NOON, 8000)).toBe(0.1);
  });

  it('NextEnergy: minus the sales fee, the floor after it', () => {
    const n = rule('nextenergy');
    expect(feedInValue(n, 0.1, NOON)).toBeCloseTo(0.09, 6);
    expect(feedInValue(n, 0.01, NOON)).toBeCloseTo(0.01405, 6);
  });

  it('with a sales fee: the market price minus the fee, also below 0', () => {
    for (const id of [
      'eneco',
      'energyzero',
      'greenchoice',
      'pure',
      'oxxio',
      'vandebron',
    ]) {
      const p = FEED_IN_PRESETS.find(x => x.id === id)!;
      expect(p.status).toBe('check');
      expect(p.rule.salesFee).toBeGreaterThan(0.01);
      expect(feedInValue(p.rule, 0.1, NOON)).toBeCloseTo(
        0.1 - p.rule.salesFee,
        9
      );
      expect(feedInValue(p.rule, 0, NIGHT)).toBeCloseTo(-p.rule.salesFee, 9);
    }
  });

  it('every one has a source and a date, and an id of its own', () => {
    const ids = FEED_IN_PRESETS.map(p => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.at(-1)).toBe('other');
    for (const p of FEED_IN_PRESETS.slice(0, -1)) {
      expect(p.source).not.toBe('');
      expect(p.date).toMatch(/^2026-\d\d-\d\d$/);
      expect(p.buyIncl).toBeGreaterThan(0);
    }
  });
});

describe('the formula for Homey Energie (by day)', () => {
  it('is what the app itself counts by day, for every supplier', () => {
    for (const p of FEED_IN_PRESETS) {
      const f = compileFormula(homeyFormula(p.rule));
      expect(f.apply({ price: 0.1 })).toBeCloseTo(
        feedInValue(p.rule, 0.1, JUNE_NOON),
        6
      );
    }
  });

  it('reads as one would write it', () => {
    expect(homeyFormula(rule('zonneplan'))).toBe(
      '{{ ([[price]] + 0.0165) * 1.1 }}'
    );
    expect(homeyFormula(rule('tibber'))).toBe('{{ [[price]] }}');
    expect(homeyFormula(rule('budget'))).toBe('{{ [[price]] * 1.3 }}');
    expect(homeyFormula(rule('frank'))).toBe('{{ [[price]] * 1.15 + 0.015 }}');
    expect(homeyFormula(rule('eneco'))).toBe('{{ [[price]] - 0.0189 }}');
  });
});

describe('the settings page', () => {
  // The page has the same sums in its own script (a change of an amount
  // shows at once); taken out of the file here and set beside the app's.
  const html = readFileSync('settings/index.html', 'utf8');
  const part = (name: string): string => {
    const from = html.indexOf(`      function ${name}(`);
    const to = html.indexOf('\n      }\n', from);
    expect(from).toBeGreaterThan(0);
    return html.slice(from, to + 9);
  };
  const page = runInNewContext(
    `${part('fiValue')}${part('fiFormula')}({ fiValue, fiFormula })`
  ) as {
    fiValue: (r: FeedInRule, p: number, day: boolean) => number;
    fiFormula: (r: FeedInRule) => string;
  };

  it('counts as the app does, by day and at night', () => {
    const rules = [
      ...FEED_IN_PRESETS.map(p => p.rule),
      feedInUse({
        supplier: 'other',
        overrides: {
          fee: 0.01,
          bonusPct: 20,
          bonusWhen: 'sun',
          bonusOver: 'price_fee',
          bonusCap: 0.08,
          salesFee: 0.02,
          floor: 'before',
          buyFee: 0.0165,
        },
      })!.rule,
    ];
    for (const r of rules) {
      expect(page.fiFormula(r)).toBe(homeyFormula(r));
      for (const p of [-0.1, -0.01, 0, 0.005, 0.05, 0.1, 0.25]) {
        expect(page.fiValue(r, p, true)).toBeCloseTo(
          feedInValue(r, p, JUNE_NOON),
          9
        );
        expect(page.fiValue(r, p, false)).toBeCloseTo(
          feedInValue(r, p, NIGHT),
          9
        );
      }
    }
  });

  it('has the words for every supplier in both languages', () => {
    for (const lang of ['nl', 'en']) {
      const j = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: { feedin: Record<string, string> };
      };
      for (const p of FEED_IN_PRESETS) {
        expect(j.settings.feedin[`note_${p.note}`]).toBeTruthy();
      }
    }
  });
});

describe('the stored choice', () => {
  it('is null for junk and for an unknown supplier', () => {
    for (const raw of [
      null,
      undefined,
      'zonneplan',
      7,
      [],
      {},
      { supplier: '' },
      { supplier: 'essent' },
      { supplier: { id: 'zonneplan' } },
    ]) {
      expect(readFeedIn(raw)).toBeNull();
      expect(feedInUse(raw)).toBeNull();
    }
  });

  it('keeps only amounts that can be right', () => {
    expect(
      readFeedIn({
        supplier: 'zonneplan',
        overrides: {
          fee: '0,02',
          bonusPct: -5,
          salesFee: 'x',
          // Not for a supplier in the list.
          yearKwh: 1,
          feeWhen: 'always',
          evil: 1,
        },
      })
    ).toEqual({ supplier: 'zonneplan', overrides: { fee: 0.02 } });
    expect(readFeedIn({ supplier: 'tibber', overrides: 'none' })).toEqual({
      supplier: 'tibber',
      overrides: {},
    });
  });

  it('another supplier: everything free', () => {
    const use = feedInUse({
      supplier: 'other',
      overrides: {
        fee: 0.01,
        feeWhen: 'sun',
        bonusPct: 20,
        bonusWhen: 'window', // no hours to fill in: not taken
        bonusOver: 'price_fee',
        bonusCap: 0.15,
        salesFee: 0.005,
        yearKwh: 3000,
        floor: 'before',
        buyFee: 0.0165,
      },
    })!;
    expect(use.rule).toMatchObject({
      feeWhen: 'sun',
      bonusWhen: 'always',
      bonusCap: 0.15,
      yearKwh: 3000,
      floor: 'before',
    });
    // (0,20 + 0,01) + 20 % over at most 0,15 − 0,005.
    expect(feedInValue(use.rule, 0.2, NOON)).toBeCloseTo(0.235, 6);
  });

  it('has a key that changes with every amount', () => {
    const key = (o: object, supplier = 'zonneplan') =>
      feedInUse({ supplier, overrides: o })!.key;
    expect(key({})).toBe(
      'leverancier zonneplan | 0.0165 sun | 10% sun price_fee - | -0 | 7500 kWh | before 0.0165'
    );
    const keys = [
      key({}),
      key({ fee: 0.02 }),
      key({ bonusPct: 0 }),
      key({ salesFee: 0.01 }),
      key({}, 'tibber'),
      key({}, 'anwb'),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('which value counts (priority)', () => {
  const homey = exportRule('[[price]] * 2');
  const use = feedInUse({ supplier: 'zonneplan' });

  it('the chosen supplier, then Homey Energie, then the fixed price', () => {
    expect(exportWorth(use, homey, 0.05).at(0.1, NOON)).toBeCloseTo(0.12815, 6);
    expect(exportWorth(null, homey, 0.05).at(0.1, NOON)).toBe(0.2);
    expect(exportWorth(null, exportRule(null), 0.05).at(0.1, NOON)).toBe(0.05);
    expect(exportWorth(use, homey, 0.05)).toMatchObject({
      key: use!.key,
      supplier: 'Zonneplan',
    });
    expect(exportWorth(null, homey, 0.05)).toMatchObject({
      key: '[[price]] * 2',
      supplier: null,
    });
    expect(exportWorth(null, exportRule(null), 0.05).key).toBeNull();
  });

  it('the fixed price when the market price is unknown', () => {
    expect(exportWorth(use, homey, 0.05).at(null, NOON)).toBe(0.05);
    expect(exportWorth(use, homey, 0.05).at(NaN, NOON)).toBe(0.05);
    expect(exportWorth(null, homey, 0.05).at(null, NOON)).toBe(0.05);
  });

  it('counts the yearly limit with what was fed back before that day', () => {
    const w = exportWorth(use, homey, 0.05, t => (t < NOON ? 7000 : 8000));
    expect(w.at(0.1, NOON - 900_000)).toBeCloseTo(0.12815, 6);
    expect(w.at(0.1, NOON)).toBeCloseTo(0.1, 6);
  });
});

describe('kWh fed back this year', () => {
  const day = (iso: string, delta: number | null): Aggregate =>
    ({ signalId: 3, ts: at(iso) / 1000, n: 1440, delta }) as Aggregate;
  const reads: Array<[string, number, number]> = [];
  const storage = (rows: Aggregate[]) =>
    ({
      listSignals: () => [{ key: 'p1/meter_power.returned', id: 3 }],
      readAggregatesFor: (
        level: string,
        ids: readonly number[],
        from: number,
        to: number
      ) => {
        reads.push([level, from, to]);
        return rows.filter(
          r => ids.includes(r.signalId) && r.ts >= from && r.ts < to
        );
      },
    }) as unknown as Storage;

  it('adds the days of the calendar year before the day asked', () => {
    const rows = [
      day('2027-12-30T23:00:00Z', 10), // 31 December 2027
      day('2027-12-31T23:00:00Z', 4), // 1 January 2028
      day('2028-01-01T23:00:00Z', -1), // a meter swap: 0
      day('2028-01-02T23:00:00Z', null),
      day('2028-01-03T23:00:00Z', 6),
    ];
    const nowS = at('2028-01-05T10:00:00Z') / 1000;
    const days = readSoldDays(
      storage(rows),
      'p1/meter_power.returned',
      nowS,
      AMS
    )!;
    expect(reads).toEqual([['day', at('2026-12-31T23:00:00Z') / 1000, nowS]]);
    const sold = soldLookup(days, AMS);
    expect(sold(at('2028-01-05T10:00:00Z'))).toBe(10);
    // The quarters of one day, then the next one.
    expect(sold(at('2028-01-04T22:45:00Z'))).toBe(4);
    expect(sold(at('2028-01-04T23:00:00Z'))).toBe(10);
    // A new year starts at 0, and last year keeps its own count.
    expect(sold(at('2028-01-01T12:00:00Z'))).toBe(0);
    expect(sold(at('2027-12-31T22:45:00Z'))).toBe(0);
  });

  it('is unknown without the counter', () => {
    expect(readSoldDays(storage([]), null, 1.9e9, AMS)).toBeNull();
    expect(readSoldDays(storage([]), 'x/returned', 1.9e9, AMS)).toBeNull();
  });
});
