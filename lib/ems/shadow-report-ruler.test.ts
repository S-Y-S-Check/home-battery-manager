import { describe, expect, it } from 'vitest';
import type { ContextRow, Storage } from '../db/types';
import { EFF_SOURCE, EFF_VERSION, type EffSums } from './battery-efficiency';
import { EVAL_KEY, EVAL_SOURCE } from './evaluate-day';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from './price-log';
import type { PriceSummary } from './price-summary';
import { shadowReport } from './shadow-report';

/**
 * 0.5.4: the price ruler in the report, from the kept prices of
 * the days before, the evaluated days and the plan's own settings.
 */

const AMS = 'Europe/Amsterdam';
/** Fri 18-12-2026 10:00 in Amsterdam. */
const NOW = Date.parse('2026-12-18T09:00:00Z');
const MID18 = Date.parse('2026-12-17T23:00:00Z');

const q = (base: number, cheap: number, dear: number): number[] =>
  Array.from({ length: 96 }, (_, k) =>
    k >= 8 && k < 16 ? cheap : k >= 68 && k < 76 ? dear : base
  );

const day = (date: string, out: number, me: number, none: number) => ({
  v: 6,
  date,
  quarters: 96,
  planned: 96,
  prices: 'Homey Energie (bewaard)',
  socStart: 30,
  measured: { cost: me, net: me, socEnd: 30 },
  app: { cost: me, net: me, socEnd: 30 },
  self: { cost: me, net: me, socEnd: 30 },
  none: { cost: none },
  houseKwh: 10,
  meanPrice: 0.3,
  store: {
    outKwh: out,
    costPerKwh: null,
    valuePerKwh: null,
    endKwh: 2,
    endCostEur: 1,
  },
});

function storage(extra: ContextRow[] = []): Storage {
  const at = (date: string): number => Date.parse(`${date}T12:00:00Z`) / 1000;
  const rows: ContextRow[] = [
    ...extra,
    ...[
      day('2026-12-17', 4, 3.4, 3),
      day('2026-12-16', 4.2, 2.6, 3),
      day('2026-12-15', 3.8, 3, 3),
    ].map(d => ({
      ts: at(d.date) + 43200,
      source: EVAL_SOURCE,
      key: EVAL_KEY,
      value: JSON.stringify(d),
    })),
    ...[
      ['2026-12-16', q(0.3, 0.2, 0.4)],
      ['2026-12-17', q(0.3, 0.28, 0.32)],
    ].map(([date, prices]) => ({
      ts: at(date as string) - 86400,
      source: PRICE_SOURCE,
      key: ACTUAL_LOG_KEY,
      value: JSON.stringify({ date, at: 0, prices }),
    })),
  ];
  return {
    readContextFor: (
      sources: string[],
      from: number,
      to: number,
      key?: string
    ) =>
      rows.filter(
        r =>
          sources.includes(r.source) &&
          (key === undefined || r.key === key) &&
          r.ts >= from &&
          r.ts <= to
      ),
  } as unknown as Storage;
}

const prices: PriceSummary = {
  intervalMin: 15,
  formula: null,
  line: null,
  exportFormula: null,
  now: null,
  days: [
    {
      date: '2026-12-18',
      n: 96,
      avg: 0.3,
      min: 0.25,
      minAt: '02:00',
      max: 0.36,
      maxAt: '17:00',
      start: MID18,
      q: q(0.3, 0.25, 0.36),
    },
  ],
};

const report = (ruler?: { prices: PriceSummary | null; plan: unknown }) =>
  shadowReport(storage(), null, NOW, AMS, null, 7, undefined, [], null, ruler);

describe('the report: the price ruler', () => {
  it('today, the days before with the meter, the settings of the plan', () => {
    const r = report({ prices, plan: {} })!.priceRuler!;
    // Defaults: 91 % each way, 37 W; 4,0 kWh a day ÷ 82,8 % ÷ 2,4 kW.
    expect(r).toMatchObject({ hours: 2, rtePct: 82.8, ownW: 37, shiftKwh: 4 });
    expect(r.today).toMatchObject({ gap: 0.11, loAt: '02:00', hiAt: '17:00' });
    expect(r.past.map(d => [d.date, d.lo, d.hi, d.meter])).toEqual([
      ['2026-12-16', 0.2, 0.4, 'cheaper'],
      ['2026-12-17', 0.28, 0.32, 'dearer'],
    ]);
  });

  it('with the user’s own efficiency and stand-by', () => {
    const r = report({
      prices,
      plan: { etaCPct: 80, etaDPct: 80, ownW: 10 },
    })!.priceRuler!;
    // 4,0 kWh ÷ 64 % ÷ 2,4 kW = 2,6 h: a block of 2,5 h.
    expect(r).toMatchObject({ rtePct: 64, ownW: 10, hours: 2.5 });
    // Mark 1: the cheap price × (1 ÷ 0,64 − 1).
    expect(r.loss).toBeCloseTo(r.atPrice * (1 / 0.64 - 1), 4);
  });

  it('without prices of today: from the days before; not asked: absent', () => {
    expect(report({ prices: null, plan: null })!.priceRuler!.today).toBeNull();
    expect('priceRuler' in report()).toBe(false);
  });
});

/**
 * 0.5.5: two kept days of the efficiency (battery-efficiency.ts) with one
 * trip from full to full: 10 kWh in, 7,68 kWh out, 18 h charging or still
 * and 6 h discharging at the plan's 37 W: η = 92,0 % each way, 84,6 %
 * there and back; 0,9 kWh taken in 30 h standing still: 30 W.
 */
const BAT = 'bat-1';
const sums = (over: Partial<EffSums>): EffSums => ({
  in: 0,
  out: 0,
  pv: 0,
  rest: 0,
  hRest: 0,
  hChg: 0,
  hDis: 0,
  hGap: 0,
  idle: over.rest ?? 0,
  hIdle: over.hRest ?? 0,
  ...over,
});
const day1 = sums({ in: 0.48, rest: 0.48, hRest: 16 });
const day2 = sums({
  in: 10,
  out: 7.6783,
  rest: 0.42,
  hRest: 14,
  hChg: 4,
  hDis: 6,
});
const effRows: ContextRow[] = [
  ['2026-12-16', day1, Date.parse('2026-12-16T22:00:00Z') / 1000],
  ['2026-12-17', day2, Date.parse('2026-12-17T22:00:00Z') / 1000],
].map(([date, tot, full]) => ({
  ts: Date.parse(`${date as string}T00:00:00Z`) / 1000 - 3600,
  source: EFF_SOURCE,
  key: BAT,
  value: JSON.stringify({
    v: EFF_VERSION,
    date,
    tot,
    soc0: 100,
    soc1: 100,
    full: [{ ts: full, at: tot }],
  }),
}));

describe('the report: the ruler with what the app measured (0.5.5)', () => {
  const measured = (rows: ContextRow[], id: string | null) =>
    shadowReport(storage(rows), null, NOW, AMS, id, 7, undefined, [], null, {
      prices,
      plan: {},
    })!.priceRuler!;

  it('the round trip and the stand-by of Inzicht, Accu, not the settings', () => {
    const r = measured(effRows, BAT);
    expect(r).toMatchObject({
      rtePct: 84.6,
      ownW: 30,
      rteBy: 'measured',
      ownBy: 'measured',
    });
    // Mark 1 at the measured round trip.
    expect(r.loss).toBeCloseTo(r.atPrice * (1 / 0.846 - 1), 4);
    // The scale of today: mark 2 × 1,25 or today + 2 ct.
    expect(r.axis).toEqual({ max: 15, step: 5 });
  });

  it('only the stand-by when no trip from full to full is kept', () => {
    const one = effRows.slice(1);
    // 0,42 kWh in 14 h: too few hours still (24) and no trip: settings.
    expect(measured(one, BAT)).toMatchObject({
      rteBy: 'settings',
      ownBy: 'settings',
      ownW: 37,
    });
    const long = [
      {
        ...one[0]!,
        value: JSON.stringify({
          ...(JSON.parse(one[0]!.value!) as object),
          tot: sums({ ...day2, rest: 0.75, hRest: 30, idle: 0.75, hIdle: 30 }),
        }),
      },
    ];
    expect(measured(long, BAT)).toMatchObject({
      rteBy: 'settings',
      ownBy: 'measured',
      ownW: 25,
      rtePct: 82.8,
    });
  });

  it('without a battery or kept days: the settings', () => {
    for (const r of [measured(effRows, null), measured([], BAT)]) {
      expect(r).toMatchObject({
        rtePct: 82.8,
        ownW: 37,
        rteBy: 'settings',
        ownBy: 'settings',
      });
    }
    expect(measured(effRows, 'other')).toMatchObject({ rteBy: 'settings' });
  });
});

describe('the report: a kept forecast', () => {
  const row = (value: unknown): ContextRow => ({
    ts: NOW / 1000 - 8 * 3600,
    source: 'ems:shadow',
    key: 'forecast',
    value: JSON.stringify(value),
  });
  const good = { date: '2026-12-18', roof: [400, 800], dc: [200] };

  it('one that this version does not know is left out, the rest stays', () => {
    // As another version may write it, in a back-up that is put back.
    const odd = [5, null, [], { date: 'x' }, { ...good, roof: { a: 1 } }];
    odd.push({ ...good, dc: null } as never);
    const rows = [...odd.map(row), row(good)];
    const r = shadowReport(storage(rows), null, NOW, AMS, null)!;
    expect(r.forecast).toEqual([
      {
        date: '2026-12-18',
        forecastAcKwh: 0.3,
        forecastDcKwh: 0.05,
        measuredAcKwh: null,
        measuredDcKwh: null,
      },
    ]);
  });
});
