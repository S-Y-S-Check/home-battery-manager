/**
 * 0.6.2: rows per day for the tests of the report periods, without a
 * recorded house: fixture 2 of the report (three days in week 50 of 2026),
 * made-up days and evaluated days, and the checks every report must pass.
 */
import { expect } from 'vitest';
import { localDateStart } from '../lib/db/time';
import type { ContextRow } from '../lib/db/types';
import { EVAL_KEY, EVAL_SOURCE } from '../lib/ems/evaluate-day';
import { REPORT_KEY, REPORT_SOURCE, type ReportDay } from '../lib/report/day';
import type { ReportData, ReportEval } from '../lib/report/period';
import { AMS } from './report-world';

export const dayRow = (
  date: string,
  over: Partial<ReportDay> = {}
): ReportDay => ({
  v: 1,
  date,
  q: 96,
  of: 96,
  fl: [0, 0, 0, 0, 0, 0, 0],
  gi: 0,
  go: 0,
  h: Array<number | null>(24).fill(null),
  s: Array<number | null>(24).fill(null),
  base: null,
  pk: null,
  p: null,
  eur: null,
  eq: 0,
  ek: 0,
  ex: null,
  t: null,
  b: null,
  bm: 1,
  nb: 1,
  u: [],
  uo: [0, 0],
  ...over,
});

const battery = (inKwh: number, outKwh: number, s0: number, s1: number) => ({
  in: inKwh,
  out: outKwh,
  pv: 0,
  sb: 36,
  s0,
  s1,
  lo: Math.min(s0, s1),
  hi: Math.max(s0, s1),
});

/** Fixture 2: day A (fixture 1), B (no sun) and C (40 of 96 quarters). */
export const FIXTURE_2: readonly ReportDay[] = [
  dayRow('2026-12-10', {
    fl: [3.6, 1.8, 3.6, 4.2, 0, 6.5, 4.8],
    gi: 11.3,
    go: 3.6,
    eur: [2.79, 0.9],
    eq: 96,
    ek: 11.3,
    base: 400,
    pk: [1200, '00:00'],
    p: [0.2875, 0.2, '00:00', 0.4, '16:00'],
    ex: 10,
    t: 4,
    b: battery(6.6, 4.2, 30, 60),
    u: [
      [1, 'fridge', 2.4, 0.69],
      [2, 'dishwasher', 0.8, 0.32],
    ],
  }),
  dayRow('2026-12-11', {
    fl: [0, 0, 0, 2, 0, 8, 3],
    gi: 11,
    eur: [3.3, 0],
    eq: 96,
    ek: 11,
    base: 300,
    pk: [2000, '18:15'],
    p: [0.3, -0.01, '03:00', 0.45, '18:00'],
    t: 6,
    b: battery(3, 2, 60, 65),
    u: [[1, 'fridge', 2.4, 0.72]],
  }),
  dayRow('2026-12-12', {
    q: 40,
    fl: [1, 0.5, 0.5, 0, 0, 3, 0],
    gi: 3,
    go: 0.5,
    eur: [0.9, 0.1],
    eq: 40,
    ek: 3,
    pk: [9000, '09:00'],
    ex: 5,
    b: battery(0.5, 0, 65, 70),
    u: [[1, 'fridge', 0.9, 0.27]],
  }),
];

export const evalDay = (
  date: string,
  net: number | null,
  none: number,
  over: Partial<ReportEval> = {}
): ReportEval => ({
  date,
  quarters: 96,
  planned: 96,
  measured: net === null ? null : { net },
  app: { net: 2 },
  self: { net: 2.5 },
  none: { cost: none },
  houseKwh: 12,
  ...over,
});

export const dayContext = (d: ReportDay): ContextRow => ({
  ts: localDateStart(d.date, AMS)!,
  source: REPORT_SOURCE,
  key: REPORT_KEY,
  value: JSON.stringify(d),
});

/** An evaluation, worked out `later` days after its day (at 00:20). */
export const evalContext = (d: ReportEval, later = 1): ContextRow => ({
  ts: localDateStart(d.date, AMS)! + later * 86_400 + 1200,
  source: EVAL_SOURCE,
  key: EVAL_KEY,
  value: JSON.stringify(d),
});

/** A made-up but balanced day; `k` makes the days differ. */
export function madeUpDay(date: string, k: number, devices = 3): ReportDay {
  const x = (n: number): number =>
    Math.round((((k * 37 + n) % 97) / 20) * 1e3) / 1e3;
  const fl: ReportDay['fl'] = [x(1), x(2), x(3), x(4), x(5), x(6), x(7)];
  const r3 = (v: number): number => Math.round(v * 1e3) / 1e3;
  const house = fl[0] + fl[3] + fl[5];
  const gi = r3(fl[5] + fl[6]);
  const part = r3(house / (devices + 5));
  const q = k % 11 === 5 ? 40 : 96;
  return dayRow(date, {
    q,
    fl,
    gi,
    go: r3(fl[2] + fl[4]),
    h: Array.from({ length: 24 }, (_, h) => 100 + ((k * 13 + h * 7) % 1500)),
    s: Array.from({ length: 24 }, (_, h) => (h > 8 && h < 17 ? 40 * h : 0)),
    base: 200 + (k % 50),
    pk: [1000 + (k % 700), '18:00'],
    p: [0.2513, 0.1 - (k % 9) / 50, '03:15', 0.4, '18:00'],
    eur: [r3(gi * 0.3), r3((fl[2] + fl[4]) * 0.2)],
    eq: q,
    ek: gi,
    ex: fl[0] + 1,
    t: (k % 30) - 5,
    b: battery(r3(fl[1] + fl[6]), r3(fl[3] + fl[4]), 40, 45),
    u: Array.from({ length: devices }, (_, i): ReportDay['u'][number] => [
      i + 1,
      `Device ${i + 1} in the room upstairs`,
      part,
      r3(part * 0.3),
    ]),
    uo: devices === 30 ? [2, part] : [0, 0],
  });
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** The parts of a report must add up to its totals, whatever went in. */
export function addsUp(d: ReportData): void {
  const { tot, cover } = d;
  const near = (a: number, b: number): void =>
    expect(Math.abs(a - b)).toBeLessThan(0.02);
  const [sh, sb, sg, bh, bg, gh, gb] = tot.fl as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  near(sh + bh + gh, tot.houseKwh);
  near(sh + sb + sg, tot.sunKwh);
  near(gh + gb, tot.gridInKwh);
  near(sg + bg, tot.gridOutKwh);
  // Columns.
  tot.fl.forEach((v, i) => near(sum(d.cols.map(c => c.fl?.[i] ?? 0)), v));
  near(sum(d.cols.map(c => c.gi)), tot.gridInKwh);
  near(sum(d.cols.map(c => c.go)), tot.gridOutKwh);
  near(sum(d.cols.map(c => c.eur ?? 0)), tot.netEur ?? 0);
  // Mixes: 100 % and the same kWh.
  for (const [mix, total] of [
    [d.mix.house, tot.houseKwh],
    [d.mix.sun, tot.sunKwh],
    [d.mix.devices, tot.houseKwh],
  ] as const) {
    if (mix.length === 0) continue;
    expect(sum(mix.map(p => p.pct))).toBe(100);
    near(sum(mix.map(p => p.v)), total);
  }
  // Devices.
  expect(d.dev.length).toBeLessThanOrEqual(15);
  if (!d.over) {
    near(sum(d.dev.map(x => x.kwh)) + d.devOther.kwh + d.restKwh, tot.houseKwh);
  }
  // Days.
  expect(cover.full + cover.part + cover.emptyN).toBe(cover.span);
  expect(cover.evalDays + cover.noEvalN).toBe(cover.span);
  expect(d.cost?.days ?? 0).toBe(cover.evalDays);
  expect(tot.pricedDays + cover.noPriceN).toBe(tot.days);
  if (d.cal !== null) near(sum(d.cal.map(v => v ?? 0)), tot.houseKwh);
}
