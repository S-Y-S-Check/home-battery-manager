import { describe, expect, it } from 'vitest';
import type { ContextRow } from '../db/types';
import { euroAdvice, gainStats, type ReplayDay } from '../solar/advice';
import { CONFIG, MODEL } from '../../test/replay-days';
import { readPlanSettings } from './plan-settings';
import {
  candidates,
  etaToTake,
  ladderNear,
  LADDERS,
  pointOf,
  pointOfId,
  specOf,
  startKwhOf,
  TUNE_MIN_DAYS,
  TUNE_VERSION,
  TUNE_WINDOW,
  tuneBase,
  tuneRows,
  tuneView,
  wayId,
  yardstickEta,
  type TuneDay,
  type TunePoint,
  type TuneWay,
} from './tune';

/** 0.5.6: the recalculation of the plan settings, the pure part. */

const CUR: TunePoint = pointOf(readPlanSettings({}).values);
const CUR_ID = wayId(CUR);

describe('the point the settings are at, and the name of a way', () => {
  it('defaults: 2 cents, 1 cent, 91 %, 90 %, no minimum, all the sun', () => {
    expect(CUR).toEqual({
      fc: 0.02,
      sw: 0.01,
      eta: 91,
      end: 90,
      minDay: 0,
      sun: 100,
    });
    expect(CUR_ID).toBe('0.02|0.01|91|90|0|100');
    expect(pointOfId(CUR_ID)).toEqual(CUR);
    expect(pointOfId('50')).toBeNull();
    expect(pointOfId('a|b|c|d|e|f')).toBeNull();
  });

  it('follows what is saved; the two efficiencies as their mean', () => {
    const p = pointOf(
      readPlanSettings({
        minProfitEur: 0.035,
        switchEur: 0.02,
        etaCPct: 93,
        etaDPct: 88,
        endValuePct: 80,
        solarPct: 75,
      }).values
    );
    expect(wayId(p)).toBe('0.035|0.02|90.5|80|0|75');
  });
});

describe('the values that are tried', () => {
  it('ladderNear: the nearest steps on each side, never the value itself', () => {
    expect(ladderNear(LADDERS.minProfitEur, 0.02, 2)).toEqual([
      0, 0.01, 0.03, 0.04,
    ]);
    expect(ladderNear(LADDERS.minProfitEur, 0, 2)).toEqual([0.01, 0.02]);
    expect(ladderNear(LADDERS.minProfitEur, 0.08, 2)).toEqual([0.04, 0.05]);
    // A value between two steps: its neighbours.
    expect(ladderNear(LADDERS.minProfitEur, 0.025, 1)).toEqual([0.02, 0.03]);
    expect(ladderNear(LADDERS.switchEur, 0.01, 1)).toEqual([0.005, 0.02]);
    expect(ladderNear(LADDERS.switchEur, 0.5, 1)).toEqual([0.05]);
  });

  it('with the defaults: 10 other ways, 11 with a measured efficiency', () => {
    const list = candidates(CUR, null);
    expect(list.map(c => `${c.setting}=${c.value}`)).toEqual([
      'minProfitEur=0',
      'minProfitEur=0.01',
      'minProfitEur=0.03',
      'minProfitEur=0.04',
      'switchEur=0.005',
      'switchEur=0.02',
      'endValuePct=80',
      'endValuePct=100',
      'minDayEur=0.05',
      'minDayEur=0.1',
    ]);
    const with86 = candidates(CUR, 86);
    expect(with86).toHaveLength(11); // 12 ways a day with the current one
    expect(with86.find(c => c.setting === 'eta')!.point).toEqual({
      ...CUR,
      eta: 86,
    });
  });

  it('no doubles, one setting changed at a time, never a threshold of 0', () => {
    for (const sw of [0, 0.005, 0.01, 0.03, 0.05, 0.2]) {
      for (const fc of [0, 0.02, 0.025, 0.08, 0.5]) {
        const cur = { ...CUR, sw, fc };
        const list = candidates(cur, 91);
        const ids = [wayId(cur), ...list.map(c => wayId(c.point))];
        expect(new Set(ids).size).toBe(ids.length);
        expect(list.length).toBeLessThanOrEqual(11);
        for (const c of list) {
          // A threshold that is tried is never 0 (one saved as 0 stays).
          if (c.setting === 'switchEur') expect(c.value).toBeGreaterThan(0.004);
          const off = (Object.keys(cur) as Array<keyof TunePoint>).filter(
            k => c.point[k] !== cur[k]
          );
          expect(off).toHaveLength(1);
        }
      }
    }
  });

  it('the efficiency only when the measured one differs 2 points or more', () => {
    expect(etaToTake(null, 91, 91)).toBeNull();
    expect(etaToTake(89.6, 91, 91)).toBeNull(); // 90: one point
    expect(etaToTake(89.4, 91, 91)).toBe(89);
    expect(etaToTake(91.2, 93, 91)).toBe(91); // one of the two differs
    expect(etaToTake(104, 91, 91)).toBe(100);
    expect(candidates(CUR, etaToTake(90.4, 91, 91))).toHaveLength(10);
  });

  it('how the replay plans a point', () => {
    // The current way plans with the settings as they are.
    expect(specOf(CUR, CUR)).toEqual({
      id: CUR_ID,
      sun: 1,
      plan: {
        config: { fc: 0.02, sw: 0.01, endFactor: 0.9 },
        startAction: true,
      },
    });
    expect(
      specOf({ ...CUR, eta: 86, end: 80, minDay: 0.1, sun: 75 }, CUR)
    ).toEqual({
      id: '0.02|0.01|86|80|0.1|75',
      sun: 0.75,
      plan: {
        config: { fc: 0.02, sw: 0.01, endFactor: 0.8 },
        eta: 0.86,
        minDayEur: 0.1,
        startAction: true,
      },
    });
  });
});

describe('one yardstick for every way', () => {
  it('the measured efficiency from 2 points of difference, else the settings', () => {
    expect(yardstickEta(91, 91, null)).toEqual({
      etaC: 0.91,
      etaD: 0.91,
      measured: false,
    });
    expect(yardstickEta(93, 89, 90.2)).toEqual({
      etaC: 0.9,
      etaD: 0.9,
      measured: true,
    });
    expect(yardstickEta(91, 91, 90.2).measured).toBe(false);
    expect(yardstickEta(91, 91, 86.4)).toEqual({
      etaC: 0.86,
      etaD: 0.86,
      measured: true,
    });
  });

  it('a measurement that moves a little keeps the yardstick of the kept days', () => {
    // Kept with 86 %; measured now 86.6 (87): still 86.
    expect(yardstickEta(91, 91, 86.6, 86).etaD).toBe(0.86);
    expect(yardstickEta(91, 91, 85.4, 86).etaD).toBe(0.86);
    // Two points away: the new one.
    expect(yardstickEta(91, 91, 88.2, 86).etaD).toBe(0.88);
    // The user took the measured value over: the settings, the same numbers.
    expect(yardstickEta(86, 86, 86.6, 86)).toEqual({
      etaC: 0.86,
      etaD: 0.86,
      measured: false,
    });
  });

  it('the base changes with the battery, the tariff and the yardstick only', () => {
    const base = tuneBase(MODEL, CONFIG, null);
    expect(base.startsWith(`${TUNE_VERSION}|0.05|`)).toBe(true);
    expect(tuneBase({ ...MODEL }, { ...CONFIG }, null)).toBe(base);
    // What a way's name carries is not in the base.
    expect(
      tuneBase(MODEL, { ...CONFIG, fc: 0.05, sw: 0.02, endFactor: 0.8 }, null)
    ).toBe(base);
    const others = [
      tuneBase({ ...MODEL, capKwh: 4.8 }, CONFIG, null),
      tuneBase({ ...MODEL, reserveSoc: 0.2 }, CONFIG, null),
      tuneBase({ ...MODEL, pDisKw: 1.1 }, CONFIG, null),
      tuneBase({ ...MODEL, ownW: 20 }, CONFIG, null),
      tuneBase({ ...MODEL, etaC: 0.86, etaD: 0.86 }, CONFIG, null),
      tuneBase({ ...MODEL, coldW: 800 }, CONFIG, null),
      tuneBase(MODEL, { ...CONFIG, exportPen: 0 }, null),
      tuneBase(MODEL, { ...CONFIG, exportEur: 0.1 }, null),
      tuneBase(MODEL, CONFIG, 'leverancier x'),
      tuneBase(
        MODEL,
        { ...CONFIG, battery: { ...CONFIG.battery, etaC: 0.95 } },
        null
      ),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
  });
});

// --- the kept days ------------------------------------------------------------

const BASE = 'b';
const way = (c: number, s = 3, e = 3, n = 4, g = 1): TuneWay => ({
  c,
  s,
  e,
  n,
  g,
});
const dateOf = (k: number): string =>
  new Date(Date.UTC(2026, 11, 1 + k)).toISOString().slice(0, 10);
function day(k: number, ways: Record<string, TuneWay>, over = {}): TuneDay {
  return {
    v: TUNE_VERSION,
    date: dateOf(k),
    base: BASE,
    meanP: 0.3,
    etaD: 0.9,
    ways,
    ...over,
  };
}
const row = (d: object, ts = 1): ContextRow => ({
  ts,
  source: 'ems:eval',
  key: 'tune',
  value: JSON.stringify(d),
});
const idOf = (over: Partial<TunePoint>): string => wayId({ ...CUR, ...over });

describe('the kept rows', () => {
  it('the newest row of a date, oldest first, only of this base', () => {
    const a = day(1, { [CUR_ID]: way(1) });
    const b = day(0, { [CUR_ID]: way(2) });
    const again = day(1, { [CUR_ID]: way(3) });
    const other = day(2, { [CUR_ID]: way(4) }, { base: 'other' });
    const later = day(0, { [CUR_ID]: way(5) }, { base: 'other' });
    const kept = tuneRows(
      [
        row(a),
        row(b),
        row(again),
        row(other),
        { ...row(a), value: 'x' },
        { ...row(a), value: null },
        row({ ...a, v: 99 }),
        row({ ...a, ways: null }),
      ],
      BASE
    );
    expect(kept.map(d => [d.date, d.ways[CUR_ID]!.c])).toEqual([
      [dateOf(0), 2],
      [dateOf(1), 3],
    ]);
    // A newer row of a date with another base: that date is to be done again.
    expect(
      tuneRows([row(a), row(b), row(later)], BASE).map(d => d.date)
    ).toEqual([dateOf(1)]);
  });
});

describe('the chain from day to day', () => {
  const prev = day(0, { [CUR_ID]: way(1, 3, 4.2), x: way(1, 3, 2.5) });
  it('a way starts with what it ended the day before with', () => {
    expect(startKwhOf(prev, {}, CUR_ID, CUR_ID, 3.6)).toBe(4.2);
    expect(startKwhOf(prev, { ways: {} }, 'x', CUR_ID, 3.6)).toBe(2.5);
  });
  it('a new way starts where the current way started that day', () => {
    const today = { ways: { [CUR_ID]: way(1, 4.2, 5) } };
    expect(startKwhOf(prev, today, 'new', CUR_ID, 3.6)).toBe(4.2);
  });
  it('after a missing day every way starts at the measured charge', () => {
    expect(startKwhOf(null, {}, CUR_ID, CUR_ID, 3.6)).toBe(3.6);
    const today = { ways: { [CUR_ID]: way(1, 3.6, 5) } };
    expect(startKwhOf(null, today, 'x', CUR_ID, 3.6)).toBe(3.6);
    // The current way is new itself (a value just saved): measured too.
    expect(startKwhOf(prev, {}, 'saved', 'saved', 3.6)).toBe(3.6);
  });
});

describe('the sums', () => {
  it('the days add up to the cost less the worth of what is left at the very end', () => {
    const id3 = idOf({ fc: 0.03 });
    // Three chained days: each way starts where it ended.
    const cur = [way(1.0, 3.0, 4.0), way(1.2, 4.0, 2.0), way(0.8, 2.0, 3.5)];
    const alt = [way(0.9, 3.0, 2.5), way(1.1, 2.5, 2.5), way(0.7, 2.5, 1.0)];
    const prices = [0.2, 0.3, 0.4];
    const days = cur.map((w, k) =>
      day(k, { [CUR_ID]: w, [id3]: alt[k]! }, { meanP: prices[k] })
    );
    const v = tuneView(days, CUR, dateOf(2));
    const s = v.settings.find(x => x.id === 'minProfitEur')!;
    expect(s.values).toHaveLength(1);
    const worth = 0.9 * 0.9 * 0.3; // etaD × 0.9 × the mean of the three prices
    const total = (w: TuneWay[]): number =>
      w.reduce((sum, x) => sum + x.c, 0) - worth * (w[2]!.e - w[0]!.s);
    expect(s.values[0]!.sum).toBeCloseTo(total(alt) - total(cur), 4);
    expect(s.values[0]!.perDay).toBeCloseTo((total(alt) - total(cur)) / 3, 4);
    expect(s.values[0]!.days).toBe(3);
    // Yesterday alone: that day's cost and what it left more or less.
    expect(s.values[0]!.yesterday).toBeCloseTo(
      0.7 - worth * (1.0 - 2.5) - (0.8 - worth * (3.5 - 2.0)),
      4
    );
    expect(v).toMatchObject({
      days: 3,
      need: TUNE_MIN_DAYS,
      from: dateOf(0),
      to: dateOf(2),
      redo: false,
      yardstick: { etaPct: 90, measured: false },
    });
  });

  it('yesterday is null when the newest day is older; switches and charge per day', () => {
    const id3 = idOf({ fc: 0.03 });
    const days = [0, 1].map(k =>
      day(k, {
        [CUR_ID]: way(1, 3, 3, 8 + 2 * k, 2),
        [id3]: way(0.9, 3, 3, 4, 1 + k),
      })
    );
    const v = tuneView(days, CUR, dateOf(5)).settings[0]!.values[0]!;
    expect(v).toMatchObject({
      value: 0.03,
      perDay: -0.1,
      sum: -0.2,
      wins: 2,
      yesterday: null,
      switches: 4,
      chargedKwh: 1.5,
      nowSwitches: 9,
      nowChargedKwh: 2,
    });
  });

  it('only the last 28 days, and only days that have the current way', () => {
    const id3 = idOf({ fc: 0.03 });
    const days = Array.from({ length: 40 }, (_, k) =>
      day(
        k,
        k % 2 === 0
          ? { [CUR_ID]: way(1), [id3]: way(0.9) }
          : { [idOf({ fc: 0.05 })]: way(1), [id3]: way(0.9) }
      )
    );
    const v = tuneView(days, CUR, dateOf(39));
    // 28 days kept, 14 of them with the way now in use: those count.
    expect(TUNE_WINDOW).toBe(28);
    expect(v.days).toBe(14);
    expect(v.from).toBe(dateOf(12));
    expect(v.to).toBe(dateOf(38));
    expect(v.redo).toBe(false);
    expect(v.settings[0]!.values).toHaveLength(1);
    expect(v.settings[0]!.values[0]!.days).toBe(14);
  });
});

describe('the advice per setting', () => {
  const id3 = idOf({ fc: 0.03 });
  const days = (n: number, alt: (k: number) => number): TuneDay[] =>
    Array.from({ length: n }, (_, k) =>
      day(k, { [CUR_ID]: way(1), [id3]: way(alt(k)) })
    );
  const advice = (list: TuneDay[]) =>
    tuneView(list, CUR, dateOf(list.length - 1)).settings.find(
      s => s.id === 'minProfitEur'
    )!;

  it('few: under 14 days, also when nothing is worked out', () => {
    expect(advice(days(13, () => 0.5))).toMatchObject({
      why: 'few',
      days: 13,
      best: 0.03,
      current: 0.02,
    });
    const none = tuneView([], CUR, dateOf(0));
    expect(none.days).toBe(0);
    expect(none.settings.map(s => s.id)).toEqual([
      'minProfitEur',
      'switchEur',
      'eta',
      'endValuePct',
      'minDayEur',
    ]);
    expect(none.settings.every(s => s.why === 'few' && s.days === 0)).toBe(
      true
    );
  });

  it('best: no other value was cheaper', () => {
    expect(advice(days(14, () => 1.05))).toMatchObject({
      why: 'best',
      best: null,
      gain: 0,
      wins: 0,
    });
  });

  it('small: under 2 cents a day', () => {
    expect(advice(days(14, () => 0.985))).toMatchObject({
      why: 'small',
      best: 0.03,
      gain: 0.015,
    });
  });

  it('better: above 2 × sd / √n and cheaper on at least 60 % of the days', () => {
    const a = advice(days(14, k => (k % 5 === 0 ? 1.01 : 0.94)));
    expect(a).toMatchObject({ why: 'better', best: 0.03, wins: 11 });
    expect(a.gain).toBeCloseTo((11 * 0.06 - 3 * 0.01) / 14, 3);
  });

  it('unsure: a gain that rests on a few days', () => {
    // One very good day and thirteen that cost a little.
    expect(advice(days(14, k => (k === 0 ? 0 : 1.005)))).toMatchObject({
      why: 'unsure',
      best: 0.03,
      wins: 1,
    });
    // Cheaper on half of the days only.
    expect(advice(days(14, k => (k % 2 === 0 ? 0.8 : 1.1))).why).toBe('unsure');
  });

  it('the same rule as the solar advice (gainStats), which gives what it gave', () => {
    expect(gainStats([])).toEqual({ gain: 0, wins: 0, sure: false });
    const diff = [0.06, 0.06, -0.01, 0.06, 0.06, 0.06, 0.06];
    const g = gainStats(diff);
    expect(g.gain).toBeCloseTo(0.05, 12);
    expect(g.wins).toBe(6);
    expect(g.sure).toBe(true);
    // euroAdvice as before 0.5.6: the numbers of its own formula.
    const solar: ReplayDay[] = Array.from({ length: 14 }, (_, k) => ({
      date: dateOf(k),
      net: {
        50: 1.2,
        75: k % 5 === 0 ? 1.01 : 0.94,
        100: 1,
        125: 1.1,
        m: 0.9,
      },
    }));
    expect(euroAdvice(solar, 100)).toEqual({
      days: 14,
      need: 14,
      current: 100,
      extra: { 50: 0.245, 75: 0, 100: 0.045, 125: 0.145 },
      perfect: 0.055,
      best: 75,
      gain: 0.045,
      wins: 11,
      change: true,
      why: 'better',
    });
  });

  it('the cheapest among the values with enough days', () => {
    const id1 = idOf({ fc: 0.01 });
    const list = Array.from({ length: 16 }, (_, k) =>
      day(k, {
        [CUR_ID]: way(1),
        [id3]: way(0.95),
        // Worked out on the last three days only, and much cheaper there.
        ...(k >= 13 ? { [id1]: way(0.5) } : {}),
      })
    );
    const a = advice(list);
    expect(a.values.map(v => [v.value, v.days])).toEqual([
      [0.01, 3],
      [0.03, 16],
    ]);
    expect(a).toMatchObject({ why: 'better', best: 0.03, days: 16 });
  });

  it('never proposes a threshold of 0, whatever was worked out before', () => {
    const zero = idOf({ sw: 0 });
    const half = idOf({ sw: 0.005 });
    const list = Array.from({ length: 14 }, (_, k) =>
      day(k, { [CUR_ID]: way(1), [zero]: way(0.2), [half]: way(0.99) })
    );
    const s = tuneView(list, CUR, dateOf(13)).settings.find(
      x => x.id === 'switchEur'
    )!;
    expect(s.values.map(v => v.value)).toEqual([0.005]);
    expect(s).toMatchObject({ why: 'small', best: 0.005 });
  });

  it('offers the two numbers the app checks itself only when they matter', () => {
    const e80 = idOf({ end: 80 });
    const m5 = idOf({ minDay: 0.05 });
    const list = Array.from({ length: 14 }, (_, k) =>
      day(k, {
        [CUR_ID]: way(1),
        [e80]: way(k % 5 === 0 ? 1.01 : 0.94),
        [m5]: way(0.995),
      })
    );
    const v = tuneView(list, CUR, dateOf(13));
    const by = Object.fromEntries(v.settings.map(s => [s.id, s]));
    expect(by.endValuePct).toMatchObject({
      why: 'better',
      best: 80,
      offer: true,
    });
    expect(by.minDayEur).toMatchObject({ why: 'small', offer: false });
    expect(by.minProfitEur!.offer).toBeUndefined();
    expect(by.eta).toMatchObject({ current: 91, values: [], why: 'few' });
  });

  it('a value that was taken over keeps its days: the old value is the other one now', () => {
    const list = days(14, k => (k % 5 === 0 ? 1.01 : 0.94));
    const now = { ...CUR, fc: 0.03 };
    const s = tuneView(list, now, dateOf(13)).settings[0]!;
    expect(s.current).toBe(0.03);
    expect(s.values.map(v => v.value)).toEqual([0.02]);
    expect(s.values[0]!.perDay).toBeGreaterThan(0); // 2 cents was dearer
    expect(s).toMatchObject({ why: 'best', best: null });
  });

  it('a way that differs in two numbers, or in the sun, is not compared', () => {
    const list = Array.from({ length: 14 }, (_, k) =>
      day(k, {
        [CUR_ID]: way(1),
        [idOf({ fc: 0.03, sw: 0.02 })]: way(0.5),
        [idOf({ fc: 0.03, sun: 75 })]: way(0.5),
        '100': way(0.5),
      })
    );
    const v = tuneView(list, CUR, dateOf(13));
    expect(v.settings.every(s => s.values.length === 0)).toBe(true);
  });

  it('says it started again, until the first day is in', () => {
    expect(tuneView([], CUR, dateOf(0), { redo: true }).redo).toBe(true);
    const one = [day(0, { [CUR_ID]: way(1) })];
    expect(tuneView(one, CUR, dateOf(0), { redo: true }).redo).toBe(false);
    expect(
      tuneView(one, CUR, dateOf(0), {
        yardstick: { etaPct: 86, measured: true },
      }).yardstick
    ).toEqual({ etaPct: 86, measured: true });
    expect(
      tuneView([day(0, { [CUR_ID]: way(1) }, { m: 1, etaD: 0.86 })], CUR, '')
        .yardstick
    ).toEqual({ etaPct: 86, measured: true });
  });

  it('counts only the days worked out with the numbers now in use', () => {
    const id3 = idOf({ fc: 0.03 });
    const list = Array.from({ length: 14 }, (_, k) =>
      day(k, { [CUR_ID]: way(1), [id3]: way(0.9) })
    );
    expect(tuneView(list, CUR, dateOf(13))).toMatchObject({
      days: 14,
      from: dateOf(0),
      to: dateOf(13),
      redo: false,
    });
    // Another solar percentage, or a minimum profit that was never worked
    // out: no kept day holds that way, so none counts and it starts again.
    for (const cur of [
      { ...CUR, sun: 75 },
      { ...CUR, fc: 0.08 },
    ]) {
      const v = tuneView(list, cur, dateOf(13), { redo: false });
      expect(v).toMatchObject({ days: 0, from: null, to: null, redo: true });
      expect(v.settings.every(s => s.days === 0 && s.why === 'few')).toBe(true);
      // The yardstick is still that of the newest kept day.
      expect(v.yardstick).toEqual({ etaPct: 90, measured: false });
    }
    // The first night with the new number: one day, no longer "again".
    const cur = { ...CUR, sun: 75 };
    const next = [...list, day(14, { [wayId(cur)]: way(1) })];
    expect(tuneView(next, cur, dateOf(14))).toMatchObject({
      days: 1,
      from: dateOf(14),
      to: dateOf(14),
      redo: false,
    });
    // Taking over a value that was worked out: its days stay.
    const taken = tuneView(list, { ...CUR, fc: 0.03 }, dateOf(13));
    expect(taken).toMatchObject({ days: 14, from: dateOf(0), redo: false });
    expect(taken.settings[0]!.values.map(x => x.value)).toEqual([0.02]);
  });
});
