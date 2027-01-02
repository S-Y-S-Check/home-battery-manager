import { describe, expect, it } from 'vitest';
import type { PriceSummary } from '../ems/price-summary';
import {
  blockSpread,
  priceRuler,
  rulerAxis,
  rulerOwn,
  rulerShift,
  rulerZone,
  RULER_BACK_DAYS,
  RULER_MAX_H,
  RULER_MIN_H,
  type RulerBattery,
  type RulerInput,
} from './price-ruler';

const ZONE = 'Europe/Amsterdam';
/** Local midnight of 18-12-2026 in Amsterdam (UTC+1). */
const MID18 = Date.parse('2026-12-17T23:00:00Z');
const DAY = 86_400_000;

/** The plan's own numbers (defaults of tab Instellingen). */
const battery: RulerBattery = {
  capKwh: 7.2,
  minSoc: 0.1,
  maxSoc: 1,
  pChgKw: 2.4,
  etaC: 0.91,
  etaD: 0.91,
  ownW: 36,
};

/** 96 quarters at `base`, with runs of other prices: [first, n, price]. */
function quarters(
  base: number,
  ...runs: Array<[number, number, number]>
): number[] {
  const q = Array<number>(96).fill(base);
  for (const [k, n, p] of runs) for (let j = k; j < k + n; j++) q[j] = p;
  return q;
}

/** Cheap 02:00–04:00 (0,25), dear 17:00–19:00 (0,36), one spike at 20:00. */
const today = quarters(0.3, [8, 8, 0.25], [68, 8, 0.36], [80, 1, 0.5]);

const summary = (
  days: Array<{ date: string; start: number; q: number[] }>
): PriceSummary => ({
  intervalMin: 15,
  formula: null,
  line: null,
  exportFormula: null,
  now: null,
  days: days.map(d => ({
    ...d,
    n: d.q.length,
    avg: d.q.reduce((s, x) => s + x, 0) / d.q.length,
    min: Math.min(...d.q),
    minAt: '00:00',
    max: Math.max(...d.q),
    maxAt: '00:00',
  })),
});

/** An evaluated day: the battery gave `out` kWh; the meter against none. */
const evalDay = (date: string, out: number, me?: number, none = 3) => ({
  date,
  store: { outKwh: out },
  ...(me === undefined ? { measured: null } : { measured: { net: me } }),
  none: { cost: none },
});
const worked = [
  evalDay('2026-12-17', 4.0, 3.2),
  evalDay('2026-12-16', 4.1, 2.8),
  evalDay('2026-12-15', 0.04, 3.0),
  evalDay('2026-12-14', 3.9),
];

const input = (over: Partial<RulerInput> = {}): RulerInput => ({
  prices: summary([{ date: '2026-12-18', start: MID18, q: today }]),
  kept: null,
  battery,
  days: worked,
  today: '2026-12-18',
  timeZone: ZONE,
  ...over,
});

describe('the cheapest and the dearest block of a day', () => {
  it('compares runs by their mean, not single quarters', () => {
    // The spike of 0,50 at 20:00 is one quarter: the 2 hours from 17:00
    // stay the dearest.
    expect(blockSpread(today, 8)).toEqual({
      lo: 0.25,
      hi: 0.36,
      loK: 8,
      hiK: 68,
    });
    // One quarter: the spike.
    expect(blockSpread(today, 1)).toMatchObject({ hi: 0.5, hiK: 80 });
  });

  it('skips a run with a gap; the first one wins a tie', () => {
    const q: Array<number | null> = [0.3, null, 0.2, 0.2, 0.4, 0.4, 0.2, 0.2];
    expect(blockSpread(q, 2)).toEqual({ lo: 0.2, hi: 0.4, loK: 2, hiK: 4 });
    expect(blockSpread([0.3, null, 0.3], 2)).toBeNull();
  });

  it('garbage gives null', () => {
    for (const [list, n] of [
      [null, 4],
      ['x', 4],
      [today, 0],
      [today, 2.5],
      [today, 97],
      [[], 1],
    ] as Array<[unknown, number]>) {
      expect(blockSpread(list, n)).toBeNull();
    }
  });
});

describe('the two marks', () => {
  it('a zone by where the difference falls', () => {
    expect(rulerZone(0.05, 0.058, 0.12)).toBe(0);
    expect(rulerZone(0.058, 0.058, 0.12)).toBe(1);
    expect(rulerZone(0.119, 0.058, 0.12)).toBe(1);
    expect(rulerZone(0.12, 0.058, 0.12)).toBe(2);
  });

  it('kWh a day: the middle of the days the battery worked', () => {
    expect(rulerShift(worked, 5.9)).toEqual({ kwh: 4.0, by: 'measured', n: 3 });
    // At most a full battery.
    expect(rulerShift(worked, 3.5)).toMatchObject({ kwh: 3.5, by: 'measured' });
    // Fewer than three working days: a full battery.
    expect(rulerShift(worked.slice(2), 5.9)).toEqual({
      kwh: 5.9,
      by: 'full',
      n: 0,
    });
    expect(rulerShift([null, 'x', { store: null }], 5.9).by).toBe('full');
  });
});

describe('the price ruler', () => {
  it('today: the block, the marks and where the day falls', () => {
    const r = priceRuler(input())!;
    // 4,0 kWh out ÷ 82,8 % ÷ 2,4 kW = 2,0 h.
    expect(r.hours).toBe(2);
    expect(r.rtePct).toBe(82.8);
    expect(r).toMatchObject({ shiftKwh: 4, shiftBy: 'measured', shiftDays: 3 });
    expect(r.atPrice).toBe(0.25);
    // Mark 1: 0,25 × (1 ÷ 0,8281 − 1) = 5,2 ct.
    expect(r.loss).toBeCloseTo(0.0519, 4);
    // Mark 2: + 36 W × 24 h × € 0,3029 ÷ 4,0 kWh = 6,5 ct.
    expect(r.avgPrice).toBeCloseTo(0.3029, 4);
    expect(r.back).toBeCloseTo(0.0519 + (0.864 * 0.302917) / 4, 4);
    expect(r.today).toEqual({
      date: '2026-12-18',
      lo: 0.25,
      hi: 0.36,
      gap: 0.11,
      loAt: '02:00',
      hiAt: '17:00',
      zone: 1,
      meter: null,
    });
    expect(r.tomorrow).toBeNull();
    expect(r.past).toEqual([]);
  });

  it('0.7.0: an hour without a price keeps the times and is in no block', () => {
    // Homey gave no price from 10:00 to 11:00 (`at`: price-summary.ts).
    const slots = Array.from({ length: 96 }, (_, k) => k);
    const less = (gone: number, q: readonly number[]) => {
      const at = slots.filter(k => k < gone || k >= gone + 4);
      const [d] = summary([
        { date: '2026-12-18', start: MID18, q: at.map(k => q[k]!) },
      ]).days;
      return { ...summary([]), days: [{ ...d!, at }] };
    };
    expect(priceRuler(input({ prices: less(40, today) }))!.today).toMatchObject(
      { lo: 0.25, hi: 0.36, loAt: '02:00', hiAt: '17:00' }
    );
    // Dear from 09:00 and from 11:00 with nothing known between them: that is
    // no block of two hours. The dearest is that of 17:00.
    const around = quarters(0.3, [8, 8, 0.25], [36, 12, 0.5], [68, 8, 0.45]);
    expect(
      priceRuler(input({ prices: less(40, around) }))!.today
    ).toMatchObject({ hi: 0.45, loAt: '02:00', hiAt: '17:00' });
  });

  it('tomorrow with it; both against the same marks', () => {
    const wide = quarters(0.3, [12, 8, 0.2], [72, 8, 0.4]);
    const flat = quarters(0.3, [0, 8, 0.29]);
    const r = priceRuler(
      input({
        prices: summary([
          { date: '2026-12-18', start: MID18, q: flat },
          { date: '2026-12-19', start: MID18 + DAY, q: wide },
        ]),
      })
    )!;
    expect(r.today).toMatchObject({ gap: 0.01, zone: 0 });
    expect(r.tomorrow).toMatchObject({
      date: '2026-12-19',
      lo: 0.2,
      hi: 0.4,
      loAt: '03:00',
      hiAt: '18:00',
      zone: 2,
    });
    // The marks at the mean cheap price of the two days.
    expect(r.atPrice).toBeCloseTo((0.29 + 0.2) / 2, 4);
  });

  it('the days before from the kept prices, with what the meter said', () => {
    const kept = new Map<string, Array<number | null>>([
      ['2026-12-03', quarters(0.3, [0, 8, 0.1])], // too long ago
      ['2026-12-04', quarters(0.3, [0, 8, 0.2])],
      ['2026-12-16', [...quarters(0.3).slice(0, 48), ...Array(48).fill(null)]],
      ['2026-12-17', quarters(0.3)],
      ['2026-12-14', quarters(0.3, [8, 8, 0.24], [68, 8, 0.34])],
      ['2026-12-18', today], // today: not a day before
      ['garbage', quarters(0.3)],
    ]);
    const r = priceRuler(input({ kept }))!;
    expect(RULER_BACK_DAYS).toBe(14);
    expect(r.past.map(d => [d.date, d.gap, d.zone, d.meter])).toEqual([
      ['2026-12-04', 0.1, 1, null],
      ['2026-12-14', 0.1, 1, null],
      ['2026-12-17', 0, 0, 'dearer'],
    ]);
    // No times for a kept day; the marks from today's prices only.
    expect(r.past[0]).toMatchObject({ loAt: null, hiAt: null });
    expect(r.atPrice).toBe(0.25);
    // Measured 2,80 against 3,00: cheaper.
    const k2 = new Map([['2026-12-16', quarters(0.3)]]);
    expect(priceRuler(input({ kept: k2 }))!.past[0]!.meter).toBe('cheaper');
    const k3 = new Map([['2026-12-15', quarters(0.3)]]);
    expect(priceRuler(input({ kept: k3 }))!.past[0]!.meter).toBe('same');
  });

  it('without today’s prices: today from the kept row, else the days before', () => {
    const kept = new Map([
      ['2026-12-18', today],
      ['2026-12-17', quarters(0.3, [0, 8, 0.2])],
    ]);
    const r = priceRuler(input({ prices: null, kept }))!;
    expect(r.today).toMatchObject({ gap: 0.11, loAt: null });
    const old = priceRuler(
      input({ prices: null, kept: new Map([['2026-12-17', today]]) })
    )!;
    expect(old.today).toBeNull();
    expect(old.atPrice).toBe(0.25);
    expect(old.past).toHaveLength(1);
  });

  it('a full battery a day when it hardly worked yet', () => {
    const r = priceRuler(input({ days: [] }))!;
    // 7,2 × 90 % × 91 % = 5,9 kWh; ÷ 82,8 % ÷ 2,4 kW = 3,0 h.
    expect(r).toMatchObject({ shiftKwh: 5.9, shiftBy: 'full', shiftDays: 0 });
    expect(r.hours).toBe(3);
  });

  it('the block stays between 1 and 8 hours; hourly prices in hours', () => {
    const fast = priceRuler(input({ battery: { ...battery, pChgKw: 20 } }))!;
    expect(fast.hours).toBe(RULER_MIN_H);
    const slow = priceRuler(input({ battery: { ...battery, pChgKw: 0.2 } }))!;
    expect(slow.hours).toBe(RULER_MAX_H);
    const hourly: PriceSummary = {
      ...summary([]),
      intervalMin: 60,
      days: summary([
        {
          date: '2026-12-18',
          start: MID18,
          q: today.filter((_, k) => k % 4 === 0),
        },
      ]).days,
    };
    // Two hours = two slots: the spike of 20:00 now weighs half.
    const h = priceRuler(input({ prices: hourly }))!;
    expect(h.today).toMatchObject({ lo: 0.25, hi: 0.4, hiAt: '19:00' });
  });

  it('a negative cheap price: no loss to earn back', () => {
    const neg = quarters(0.1, [8, 8, -0.05], [68, 8, 0.3]);
    const r = priceRuler(
      input({ prices: summary([{ date: '2026-12-18', start: MID18, q: neg }]) })
    )!;
    expect(r.loss).toBe(0);
    expect(r.today!.zone).toBe(2);
  });

  it('garbage gives null', () => {
    const bad: Array<Partial<RulerInput>> = [
      { battery: null as unknown as RulerBattery },
      { battery: { ...battery, etaC: 1.2 } },
      { battery: { ...battery, etaD: 0 } },
      { battery: { ...battery, pChgKw: 0 } },
      { battery: { ...battery, maxSoc: 0.1 } },
      { battery: { ...battery, ownW: -1 } },
      { battery: { ...battery, capKwh: Number.NaN } },
      { today: 'vandaag' },
      { prices: null },
      { prices: summary([{ date: '2026-12-18', start: MID18, q: [0.3] }]) },
    ];
    for (const over of bad) expect(priceRuler(input(over))).toBeNull();
    expect(priceRuler(null as unknown as RulerInput)).toBeNull();
  });
});

describe('0.5.5: the scale of today and tomorrow', () => {
  it('just above mark 2 × 1,25 and every dot + 2 ct (screenshot 18-12)', () => {
    // Marks 5,5 and 11,2 ct, dots 6,3 and 8,6 ct: 14 ct → 15, not 30.
    expect(rulerAxis(0.112, [0.063, 0.086])).toEqual({ max: 15, step: 5 });
    // A dot past the mark: 17,3 ct + 2 → 20.
    expect(rulerAxis(0.1183, [0.0768, 0.1532])).toEqual({ max: 20, step: 5 });
    // Exactly on a step stays there; a hair above takes the next one.
    expect(rulerAxis(0.12, [])).toEqual({ max: 15, step: 5 });
    expect(rulerAxis(0.1201, [])).toEqual({ max: 20, step: 5 });
  });

  it('wider days get wider steps; small or garbage: at least 5 ct', () => {
    expect(rulerAxis(0.1, [0.35])).toEqual({ max: 40, step: 10 });
    expect(rulerAxis(0.1, [0.6])).toEqual({ max: 80, step: 20 });
    expect(rulerAxis(0.1, [1.2])).toEqual({ max: 150, step: 50 });
    expect(rulerAxis(0, [0.001])).toEqual({ max: 5, step: 5 });
    expect(rulerAxis('x', [null, undefined, Number.NaN, 'y'])).toEqual({
      max: 5,
      step: 5,
    });
    expect(rulerAxis(0.05, null as unknown as number[])).toEqual({
      max: 10,
      step: 5,
    });
  });

  it('the ruler sends it with today and tomorrow; none without them', () => {
    const r = priceRuler(input())!;
    // Mark 2 ± 11,7 ct × 1,25 = 14,6; today 11 + 2 = 13 ct: 15.
    expect(r.axis).toEqual(rulerAxis(r.back, [r.today!.gap]));
    expect(r.axis).toEqual({ max: 15, step: 5 });
    const kept = new Map([['2026-12-17', today]]);
    expect(priceRuler(input({ prices: null, kept }))!.axis).toBeNull();
  });
});

describe('0.5.5: measured efficiency and stand-by', () => {
  const set = { etaC: 0.91, etaD: 0.91, ownW: 36 };

  it('measured when the app has them, else the settings', () => {
    expect(rulerOwn(set, { rtePct: 84.6, restW: 30.4 })).toEqual({
      rte: 0.846,
      etaD: Math.sqrt(0.846),
      ownW: 30.4,
      rteBy: 'measured',
      ownBy: 'measured',
    });
    expect(rulerOwn(set, { rtePct: 84.6, restW: null })).toMatchObject({
      rte: 0.846,
      ownW: 36,
      rteBy: 'measured',
      ownBy: 'settings',
    });
    expect(rulerOwn(set, { restW: 25 })).toMatchObject({
      rte: 0.91 * 0.91,
      etaD: 0.91,
      ownW: 25,
      rteBy: 'settings',
      ownBy: 'measured',
    });
  });

  it('an odd measurement is not believed', () => {
    for (const m of [
      null,
      'x',
      [],
      { rtePct: 49, restW: 0 },
      { rtePct: 101, restW: -3 },
      { rtePct: Number.NaN, restW: 1000 },
      { rtePct: '84', restW: '30' },
    ]) {
      expect(rulerOwn(set, m)).toEqual({
        rte: 0.91 * 0.91,
        etaD: 0.91,
        ownW: 36,
        rteBy: 'settings',
        ownBy: 'settings',
      });
    }
  });

  it('the marks and the block with the measured numbers', () => {
    const plain = priceRuler(input())!;
    expect(plain).toMatchObject({ rteBy: 'settings', ownBy: 'settings' });
    const r = priceRuler(input({ measured: { rtePct: 80, restW: 24.5 } }))!;
    expect(r).toMatchObject({
      rtePct: 80,
      ownW: 24.5,
      rteBy: 'measured',
      ownBy: 'measured',
    });
    // Mark 1: 0,25 × (1 ÷ 0,80 − 1) = 6,25 ct.
    expect(r.loss).toBeCloseTo(0.0625, 4);
    // Mark 2: + 24,5 W × 24 h × the day's average ÷ 4,0 kWh.
    expect(r.back).toBeCloseTo(0.0625 + (0.588 * r.avgPrice) / 4, 4);
    // 4,0 kWh ÷ 80 % ÷ 2,4 kW = 2,1 h: still a block of 2 h.
    expect(r.hours).toBe(2);
  });
});
