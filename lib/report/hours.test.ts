import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  asked,
  asking,
  FROM,
  priceRow,
  recorded,
  source,
} from '../../test/report-day-world';
import { addsUp } from '../../test/report-rows';
import {
  DAY_S,
  AMS,
  DEC10,
  fixture1,
  KEYS,
  reportWorld,
  type Quarter,
} from '../../test/report-world';
import { FileStorage } from '../db/file-storage';
import { localDateStart } from '../db/time';
import type { ContextRow } from '../db/types';
import { costPeriods, recentCost, type CostDay } from '../ems/cost-periods';
import { energyFinished, energyToday } from '../ems/day-energy';
import { evaluateDay } from '../ems/evaluate';
import { collectDay, EVAL_KEY, EVAL_SOURCE } from '../ems/evaluate-day';
import { PRICE_SOURCE } from '../ems/price-log';
import { usageView } from '../ems/usage';
import { addDays } from '../roles/battery-periods';
import { SIGNAL_ALIASES_META, withAliases } from './alias';
import { FORECAST_ROW } from './day';
import { hoursOf } from './hours';
import { reportAnswer } from './read';

/**
 * 0.7.7 (M178): one day of the report. The days here are recorded per
 * quarter, worked out by the keeper as after a plan run, and then asked for:
 * what comes out must add up, and say what the other sheets say of that day.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sum = (xs: ReadonlyArray<number | null>): number =>
  xs.reduce<number>((a, b) => a + (b ?? 0), 0);

describe('the hours on the clock', () => {
  const at = (hours: readonly string[]): string[] =>
    hours.flatMap(h => ['00', '15', '30', '45'].map(m => `${h}:${m}`));

  it('an ordinary day has 24, each from its own first quarter', () => {
    const names = Array.from({ length: 24 }, (_, h) =>
      String(h).padStart(2, '0')
    );
    const list = hoursOf(at(names));
    expect(list.map(x => x.k)).toEqual(names.map(h => `${h}:00`));
    expect(list.map(x => x.from)).toEqual(names.map((_, h) => h * 4));
  });

  it('an hour that is skipped is not there, one that comes twice is', () => {
    expect(hoursOf(at(['00', '01', '03'])).map(x => x.k)).toEqual([
      '00:00',
      '01:00',
      '03:00',
    ]);
    expect(hoursOf(at(['01', '02', '02', '03']))).toEqual([
      { k: '01:00', from: 0 },
      { k: '02:00', from: 4 },
      { k: '02:00+', from: 8 },
      { k: '03:00', from: 12 },
    ]);
  });
});

describe('a recorded day', () => {
  it('its hours add up to the day, and say what was recorded', async () => {
    const x = await recorded({ sun: k => (k > 40 && k < 64 ? 1200 : 0) });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d).toMatchObject({
      kind: 'day',
      key: '2026-12-10',
      from: '2026-12-10',
      to: '2026-12-10',
      partial: false,
      tot: { houseKwh: 14.3, sunKwh: 9, days: 1, fullDays: 1 },
      day: { q: 96, of: 96, hours: 'ok', eur: true },
      grid: null,
      cal: null,
    });
    // One day is not its own best day; its highest quarter does count.
    expect(d.rec).toEqual({
      use: null,
      sun: null,
      cheap: null,
      dear: null,
      peak: ['2026-12-10', '00:00', 1200],
    });
    expect(d.cols.map(c => c.k).slice(0, 2)).toEqual(['00:00', '01:00']);
    expect(d.cols).toHaveLength(24);
    // 03:00: 400 W for the house, 800 W into the battery, at € 0,20.
    expect(d.cols[3]).toMatchObject({
      fl: [0, 0, 0, 0, 0, 0.4, 0.8],
      gi: 1.2,
      go: 0,
      eur: 0.24,
      p: [0.2, 0.2, 0.2],
    });
    // 12:00: 1500 W sun: 600 to the house, 300 stored, 600 to the grid.
    expect(d.cols[12]).toMatchObject({
      fl: [0.6, 0.3, 0.6, 0, 0, 0, 0],
      gi: 0,
      go: 0.6,
      eur: -0.15,
    });
    // 17:00: 900 W, of which 700 from the battery.
    expect(d.cols[17]!.fl).toEqual([0, 0, 0, 0.7, 0, 0.2, 0]);
  });

  it('per quarter: the price, what the battery did and its charge', async () => {
    const x = await recorded({
      at: k => ({ ...fixture1(k), soc: k < 24 ? 30 + k : 54 }),
    });
    const { day } = await asked(x.s, x.nowS, x.date);
    expect(day!.at[0]).toBe('00:00');
    expect(day!.at[95]).toBe('23:45');
    expect(day!.price).toEqual(x.prices);
    expect(day!.bat![4]).toBe(800);
    // Charged at night and at noon, delivered in the evening.
    expect([4, 24, 48, 70, 95].map(k => day!.act![k])).toEqual([
      1, 0, 1, -1, 0,
    ]);
    expect([0, 23, 95].map(k => day!.soc![k])).toEqual([30, 53, 54]);
  });

  it('standing still is not charging, whatever it uses itself', async () => {
    const x = await recorded({
      at: () => ({ grid: 440, roof: 0, sock: 40, cells: 0, soc: 50 }),
    });
    const { day } = await asked(x.s, x.nowS, x.date);
    expect(new Set(day!.act)).toEqual(new Set([0]));
  });

  it('the sun expected per hour is that of the row', async () => {
    const x = await recorded({ sun: k => (k >= 40 && k < 64 ? 1000 : 0) });
    const d = await asked(x.s, x.nowS, x.date);
    expect(x.kept.ex).toBe(6);
    expect(sum(d.day!.exp!)).toBeCloseTo(6, 6);
    expect(d.day!.exp![10]).toBe(1);
    expect(d.day!.exp![9]).toBe(0);
    expect(d.sunExp).toEqual({ days: 1, exp: 6, real: 9 });
    // Kept by a version that did not say from when: no hours of it.
    const y = await recorded({
      before: w =>
        w.s.writeContext([
          {
            ts: DEC10 + 1500,
            source: FORECAST_ROW.source,
            key: FORECAST_ROW.key,
            value: JSON.stringify({ date: '2026-12-10', roof: [4000] }),
          },
        ]),
    });
    const e = await asked(y.s, y.nowS, y.date);
    expect(e.day!.exp).toBeNull();
    expect(e.sunExp).toMatchObject({ exp: 1 });
  });

  it('when the biggest devices ran, and nothing made up of the others', async () => {
    const x = await recorded({
      lamps: { devices: { hall: { w: 60 } } },
      at: k => ({
        ...fixture1(k),
        plugs: { ...fixture1(k).plugs, tiny: 1, 'lamp:hall': 60 },
      }),
    });
    const { day, dev } = await asked(x.s, x.nowS, x.date);
    expect(dev.map(d => d.name)).toContain('hall');
    expect(day!.dev.map(d => d.name)).toEqual(['fridge', 'dishwasher']);
    expect(day!.dev[1]!.kwh[16]).toBe(0.8);
    expect(sum(day!.dev[1]!.kwh)).toBeCloseTo(0.8, 6);
    expect(day!.dev[0]!.kwh).toEqual(Array(24).fill(0.1));
  });

  it('two batteries, and panels on the battery itself', async () => {
    const from = {
      ...FROM,
      dcKeys: ['dc/measure_power'],
      learnKeys: { ...FROM.learnKeys, batteryAcExtra: ['sock2/measure_power'] },
      exclude: new Set([...FROM.exclude, 'dc', 'sock2']),
    };
    const x = await recorded({
      from,
      at: k => ({
        ...fixture1(k),
        grid: fixture1(k).grid! + (k < 8 ? 500 : 0),
        sock2: k < 8 ? 500 : 0,
        dc: k >= 48 && k < 52 ? 200 : 0,
        soc: 50,
      }),
    });
    const d = await asked(x.s, x.nowS, x.date, source(x.s, { from }));
    addsUp(d);
    expect(d.day!.hours).toBe('ok');
    expect(d.bat!.count).toBe(2);
    expect(d.day!.bat![0]).toBe(1300);
    expect(d.cols[12]!.fl![1]).toBeCloseTo(0.5, 3);
    // The second one unknown now: the hours do not give that day any more.
    const less = await asked(x.s, x.nowS, x.date);
    expect(less.day!.hours).toBe('other');
  });

  // Review of 02-01-2027: "accu stond stil" while its own panels filled it.
  it('the sun of its own panels charges it, without the socket', async () => {
    const from = {
      ...FROM,
      dcKeys: ['dc/measure_power'],
      exclude: new Set([...FROM.exclude, 'dc']),
    };
    const x = await recorded({
      from,
      at: k => ({
        ...fixture1(k),
        // From noon 600 W of sun: first all of it in, then 400 W to the house.
        sock: k >= 52 && k < 56 ? -400 : 0,
        dc: k >= 48 && k < 60 ? 600 : 0,
        soc: 50,
      }),
    });
    const d = (await asked(x.s, x.nowS, x.date, source(x.s, { from }))).day!;
    expect([d.act![48], d.bat![48]]).toEqual([1, 600]);
    expect([d.act![53], d.bat![53]]).toEqual([1, 200]); // it still fills up
    expect([d.act![40], d.bat![40]]).toEqual([0, 0]);
    expect(d.sun).toBe(true);
  });

  it('a device that took over the place of another one', async () => {
    const x = await recorded();
    const fridge = x.s.listSignals().find(s => s.deviceId === 'fridge')!.id;
    const other = x.id('coolbox/measure_power');
    // Another plug took its place: what it recorded stands under that one.
    const target = x.s.listSignals().find(s => s.id === other)!;
    x.s.mergeSignal('fridge/measure_power', target);
    x.s.setMeta(
      SIGNAL_ALIASES_META,
      JSON.stringify(
        withAliases([], [{ from: fridge, to: other, until: '2026-12-31' }])
      )
    );
    const { day, dev } = await asked(x.s, x.nowS, x.date);
    expect(dev.map(d => d.name)).toEqual(['coolbox', 'dishwasher']);
    expect(day!.dev.map(d => d.name)).toEqual(['coolbox', 'dishwasher']);
    expect(sum(day!.dev[0]!.kwh)).toBeCloseTo(2.4, 6);
  });
});

describe('the same day on the other sheets', () => {
  /** A day with a changing house, so no two quarters are the same. */
  const lively = (k: number): Quarter => {
    const q = fixture1(k);
    const more = (k * 37) % 190;
    return {
      ...q,
      grid: q.grid! + more,
      soc: k < 24 ? 30 + k : k < 64 ? 55 : Math.max(20, 55 - (k - 63)),
      plugs: { ...q.plugs, heater: more },
    };
  };

  it('Vandaag: what it said at midnight', async () => {
    const x = await recorded({ at: lively });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    const today = energyToday(x.s, KEYS, x.startS, x.endS);
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    expect(r2(d.tot.gridInKwh)).toBe(today.meter!.importKwh);
    expect(r2(d.tot.gridOutKwh)).toBe(today.meter!.exportKwh);
    expect(r2(d.tot.houseKwh)).toBe(today.meter!.houseKwh);
    expect(r2(d.tot.sunKwh)).toBe(today.sunKwh);
    const wh = (from: string, to: string): number =>
      (today.flows.find(f => f.from === from && f.to === to)?.w ?? 0) / 1000;
    expect(d.tot.fl[0]).toBeCloseTo(wh('sun', 'house'), 6);
    expect(d.tot.fl[3]).toBeCloseTo(wh('battery', 'house'), 6);
    expect(d.tot.fl[5]).toBeCloseTo(wh('grid', 'house'), 6);
  });

  it('Kosten: with, without and on self-consumption', async () => {
    const x = await recorded({ at: lively });
    const price = (t: number): number => x.prices![(t - x.startS) / 900]!;
    const runs: ContextRow[] = Array.from({ length: 96 }, (_, k) => ({
      ts: x.startS + k * 900 + 60,
      source: 'ems:shadow',
      key: 'run',
      value: JSON.stringify({ a0: 'SELF' }),
    }));
    const c = collectDay(
      x.s,
      { learn: FROM.learnKeys, dc: [], batteryId: 'bat', temp: null },
      x.startS,
      x.endS,
      price,
      (_t, p) => p,
      runs
    );
    const ev = evaluateDay(
      x.date,
      c.qs,
      c.socStart!,
      c.socEnd,
      {
        capKwh: 5,
        minSoc: 0.1,
        maxSoc: 1,
        pChgKw: 2.4,
        pDisKw: 2.4,
        etaC: 0.95,
        etaD: 0.95,
        etaDC: 0.97,
        ownW: 37,
        coldC: 10,
        coldW: 800,
        chgTop: [],
      },
      'kept'
    );
    x.s.writeContext([
      {
        ts: x.endS + 1200,
        source: EVAL_SOURCE,
        key: EVAL_KEY,
        value: JSON.stringify(ev),
      },
    ]);
    const d = await asked(x.s, x.nowS, x.date);
    const kosten = recentCost([ev as CostDay], 7)!;
    expect(d.cost).toMatchObject({
      none: kosten.none,
      self: kosten.self,
      measured: kosten.measured,
      days: 1,
    });
    const [month] = costPeriods([ev as CostDay], 'month');
    expect(month).toMatchObject({
      none: d.cost!.none,
      measured: d.cost!.measured,
    });
    // The electricity costs are the same euros before the charge counts.
    expect(Math.round(d.tot.netEur! * 100) / 100).toBe(ev.measured!.cost);
    expect(Math.round(d.tot.houseKwh * 10) / 10).toBe(
      Math.round(kosten.houseKwh * 10) / 10
    );
  });

  it('Apparaten: yesterday per device', async () => {
    const x = await recorded({ at: lively });
    const d = await asked(x.s, x.nowS, x.date);
    const quarters = energyFinished(x.s, KEYS, x.startS, x.endS).houseW;
    const plugs = ['fridge', 'dishwasher', 'heater'].map(id => ({
      id,
      name: id,
      className: 'socket',
      signalId: x.s.listSignals().find(s => s.deviceId === id)!.id,
      role: 'fixed' as const,
      parent: null,
    }));
    const view = usageView(
      x.s,
      [{ date: x.date, load: quarters, source: 'quarters' }] as never,
      plugs,
      AMS
    );
    const y = view.yesterday!;
    expect(y.date).toBe(x.date);
    expect(Math.abs(y.houseKwh - d.tot.houseKwh)).toBeLessThan(0.006);
    for (const p of y.plugs) {
      const mine = d.dev.find(q => q.name === p.name)!;
      expect(Math.abs(mine.kwh - p.kwh)).toBeLessThan(0.006);
      expect(Math.abs(mine.eur! - p.eur!)).toBeLessThan(0.006);
    }
    expect(y.plugs).toHaveLength(3);
  });

  it('the week with only this day in it', async () => {
    const x = await recorded({ at: lively });
    const d = await asked(x.s, x.nowS, x.date);
    const week = await asked(x.s, x.nowS, '2026-W50', null, 'week');
    expect(week.day).toBeUndefined();
    expect(d.tot).toEqual(week.tot);
    expect(d.mix).toEqual(week.mix);
    expect(d.dev).toEqual(week.dev);
    expect(d.bat).toEqual(week.bat);
  });

  it('after net metering: the worth of what went back', async () => {
    const x = await recorded({ at: lively, salderingEnd: '2026-01-01' });
    const after = { salderingEnd: '2026-01-01' };
    const d = await asked(x.s, x.nowS, x.date, source(x.s, after));
    addsUp(d);
    expect(d.day!.eur).toBe(true);
    expect(d.tot.sellEur).toBeCloseTo(d.tot.gridOutKwh * 0.05, 3);
  });
});

describe('the seven days before', () => {
  const days = async (n: number, over: (d: number) => Quarter | null) => {
    const first = '2026-12-03';
    const w = reportWorld(localDateStart(first, AMS)!);
    let last: Awaited<ReturnType<typeof recorded>> | null = null;
    for (let d = 0; d < n; d++) {
      const q = over(d);
      last = await recorded({
        storage: w,
        date: addDays(first, d),
        at: q === null ? () => ({}) : () => q,
      });
    }
    return last!;
  };
  const flat = (grid: number): Quarter => ({ grid, roof: 0, sock: 0 });

  it('their mean stands beside the day', async () => {
    const x = await days(8, d => flat(d < 7 ? 500 : 750));
    const d = await asked(x.s, x.nowS, x.date);
    expect(x.date).toBe('2026-12-10');
    expect(d.tot.housePerDay).toBe(18);
    expect(d.prev).toMatchObject({ housePerDay: 12, fullDays: 7 });
    expect(d.prev!.netPerDay).not.toBeNull();
    expect(d.lastYear).toBeNull();
  });

  it('not with too few of them, nor beside a day that is not whole', async () => {
    const few = await days(8, d => (d < 3 ? null : flat(500)));
    expect((await asked(few.s, few.nowS, few.date)).prev).toBeNull();
    const w = await days(7, () => flat(500));
    const part = await recorded({
      storage: w,
      date: '2026-12-10',
      at: k => (k < 50 ? flat(500) : {}),
    });
    const d = await asked(part.s, part.nowS, part.date);
    expect(d.tot).toMatchObject({ days: 1, fullDays: 0 });
    expect(d.prev).toBeNull();
  });
});

describe('a day that is not like the others', () => {
  it('25 hours: the hour that comes twice stands there twice', async () => {
    const x = await recorded({
      date: '2026-10-25',
      at: k => ({
        grid: k >= 8 && k < 12 ? 1000 : k >= 12 && k < 16 ? 200 : 100,
        roof: 0,
        sock: 0,
      }),
      price: k => k / 1000,
    });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.day!.of).toBe(100);
    expect(d.cols).toHaveLength(25);
    expect(d.cols.slice(1, 5).map(c => [c.k, c.gi])).toEqual([
      ['01:00', 0.1],
      ['02:00', 1],
      ['02:00+', 0.2],
      ['03:00', 0.1],
    ]);
    expect(d.day!.price).toHaveLength(100);
  });

  it('23 hours: the hour that is skipped is not there', async () => {
    const x = await recorded({
      date: '2027-03-28',
      at: k => ({ grid: k === 8 ? 1000 : 100, roof: 0, sock: 0 }),
      price: k => k / 100,
    });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.day!.of).toBe(92);
    expect(d.cols).toHaveLength(23);
    expect(d.cols.slice(1, 4).map(c => [c.k, c.gi])).toEqual([
      ['01:00', 0.1],
      ['03:00', 0.325],
      ['04:00', 0.1],
    ]);
  });

  it('measured for a part: gaps, and no zero in their place', async () => {
    const x = await recorded({
      at: k => (k >= 42 && k < 80 ? {} : fixture1(k)),
    });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.day).toMatchObject({ q: 58, of: 96, hours: 'ok' });
    expect(d.cols[10]).toMatchObject({ k: '10:00', part: 1 });
    expect(d.cols[12]).toMatchObject({ fl: null, eur: null, gi: 0 });
    // The price of an hour is known all the same.
    expect(d.cols[12]!.p).toEqual([0.25, 0.25, 0.25]);
    expect(d.day!.bat![50]).toBeNull();
    expect(d.day!.act![50]).toBeNull();
    expect(d.day!.dev[0]!.kwh[12]).toBeNull();
    expect(d.cost).toBeNull();
  });

  it('nothing measured, or not over yet: no report', async () => {
    const x = await recorded({ at: () => ({}) });
    const ask = asking(x.nowS, () => source(x.s));
    const none = { ok: false, code: 'none' };
    expect(await reportAnswer(x.s, 'day', x.date, ask)).toEqual(none);
    const y = await recorded();
    const at = (nowS: number) => asking(nowS, () => source(y.s));
    expect(
      await reportAnswer(y.s, 'day', y.date, at(y.startS + 80_000))
    ).toEqual(none);
    for (const key of ['2026-02-30', '2026-13-01', '2026-12', 'x']) {
      expect(await reportAnswer(y.s, 'day', key, at(y.nowS))).toEqual({
        ok: false,
        code: 'bad',
      });
    }
  });

  it('no sun and no plugs', async () => {
    const x = await recorded({
      at: k => ({ grid: fixture1(k).grid! < 0 ? 100 : 400, roof: 0, sock: 0 }),
    });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.tot.sunKwh).toBe(0);
    expect(d.day).toMatchObject({ dev: [], exp: null });
  });

  it('no prices: no euros, and none per hour', async () => {
    const x = await recorded({ price: null });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.tot.netEur).toBeNull();
    expect(d.day).toMatchObject({ price: null, eur: false, hours: 'ok' });
    expect(d.cols.every(c => c.eur === null && c.p === null)).toBe(true);
  });

  it('a price for a part of the day', async () => {
    const x = await recorded({ price: k => (k < 48 ? 0.3 : null) });
    const d = await asked(x.s, x.nowS, x.date);
    addsUp(d);
    expect(d.tot.partPricedDays).toBe(1);
    expect(d.day!.eur).toBe(true);
    expect(d.cols[13]).toMatchObject({ eur: null, p: null });
    expect(d.cols[13]!.fl).not.toBeNull();
  });
});

describe('what has changed since', () => {
  it('no plan run yet: the day without its hours', async () => {
    const x = await recorded();
    const d = await asked(x.s, x.nowS, x.date, null);
    expect(d.cols).toEqual([]);
    expect(d.day).toMatchObject({
      hours: 'wait',
      eur: false,
      act: null,
      soc: null,
      dev: [],
    });
    // What the database knows without the meters is there.
    expect(d.day!.price).toEqual(x.prices);
    expect(d.hours!.house[3]).toBe(400);
    expect(d.tot.houseKwh).toBe(14.3);
  });

  it('another meter: the hours do not give the day, so they stay out', async () => {
    const x = await recorded();
    const learnKeys = { ...FROM.learnKeys, pvAc: [] };
    const from = { ...FROM, learnKeys };
    const d = await asked(x.s, x.nowS, x.date, source(x.s, { from }));
    expect(d.cols).toEqual([]);
    expect(d.day).toMatchObject({ hours: 'other', bat: null, dev: [] });
    expect(d.tot.houseKwh).toBe(14.3);
  });

  it('another feed-in price: the hours without euros', async () => {
    const x = await recorded({ salderingEnd: '2026-01-01' });
    const d = await asked(
      x.s,
      x.nowS,
      x.date,
      source(x.s, { salderingEnd: '2026-01-01', worth: { at: () => 0.01 } })
    );
    expect(d.day).toMatchObject({ hours: 'ok', eur: false });
    expect(d.cols.every(c => c.eur === null)).toBe(true);
    expect(d.cols[3]!.p).toEqual([0.2, 0.2, 0.2]);
    expect(d.tot.netEur).not.toBeNull();
  });

  it('prices other than those of the row are not shown', async () => {
    const x = await recorded();
    x.s.writeContext([
      {
        ...priceRow(x.date, x.startS, Array<number>(96).fill(0.9)),
        ts: x.startS - 30_000,
      },
    ]);
    const d = await asked(x.s, x.nowS, x.date);
    expect(d.day).toMatchObject({ price: null, eur: false, hours: 'ok' });
    expect(d.price!.mean).toBe(0.2875);
  });

  it('prices that were not kept are asked for, of a recent day only', async () => {
    const x = await recorded();
    // As if Homey Energie had given them that day, and nothing kept them.
    const read = x.s.readContextFor.bind(x.s);
    x.s.readContextFor = (sources, ...rest) =>
      sources.includes(PRICE_SOURCE) ? [] : read(sources, ...rest);
    const prices = vi.fn(async (_d: string, fromS: number) => ({
      at: (t: number) => x.prices![(t - fromS) / 900]!,
    }));
    const d = await asked(x.s, x.nowS, x.date, source(x.s, { prices }));
    expect(d.day).toMatchObject({ eur: true, price: x.prices });
    expect(prices).toHaveBeenCalledTimes(1);
    const later = x.nowS + 40 * DAY_S;
    const e = await asked(x.s, later, x.date, source(x.s, { prices }));
    expect(e.day!.price).toBeNull();
    expect(prices).toHaveBeenCalledTimes(1);
    // No answer in time: the report is there all the same.
    const slow = async () => Promise.reject(new Error('no answer'));
    const f = await asked(x.s, x.nowS, x.date, source(x.s, { prices: slow }));
    expect(f.day).toMatchObject({ price: null, eur: false, hours: 'ok' });
  });
});

describe('what it costs', () => {
  it('reads the quarters of that one day, and gives a small answer', async () => {
    const w = reportWorld();
    const many = (k: number): Quarter => ({
      ...fixture1(k),
      plugs: Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`plug${i}`, 10 + i])
      ),
    });
    for (let d = 0; d < 6; d++) {
      await recorded({ storage: w, date: addDays('2026-12-10', d), at: many });
    }
    const spans: Array<[number, number, number]> = [];
    const read = w.s.readAggregatesFor.bind(w.s);
    w.s.readAggregatesFor = (level, ids, fromS, toS) => {
      expect(level).toBe('quarter');
      const rows = read(level, ids, fromS, toS);
      spans.push([fromS, toS, rows.length]);
      return rows;
    };
    for (const name of ['readRaw', 'readAggregates', 'readMinutes'] as const) {
      w.s[name] = () => {
        throw new Error(`${name}: not for a report`);
      };
    }
    const nowS = DEC10 + 6 * DAY_S + 600;
    const d = await asked(w.s, nowS, '2026-12-13');
    expect(d.day!.hours).toBe('ok');
    const startS = DEC10 + 3 * DAY_S;
    for (const [fromS, toS] of spans) {
      // The counters of the grid meter look a little beyond the day.
      expect(fromS).toBeGreaterThanOrEqual(startS - 4 * 3600);
      expect(toS).toBeLessThanOrEqual(startS + DAY_S + 4 * 3600);
    }
    // Six of the thirty plugs, and seven signals of the house.
    expect(sum(spans.map(s => s[2]))).toBeLessThan(96 * 17);
    expect(JSON.stringify(d).length).toBeLessThan(20_000);
  });

  it('files: the day, without the days before it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-report-day-'));
    dirs.push(dir);
    const x = await recorded();
    const f = new FileStorage(path.join(dir, 'files'));
    for (const s of x.s.listSignals()) f.ensureSignal(s, s.firstSeen);
    const ids = new Map(x.s.listSignals().map(s => [s.id, s.key]));
    const mine = new Map(f.listSignals().map(s => [s.key, s.id]));
    f.writeAggregates(
      'quarter',
      x.s
        .readAggregates('quarter', x.startS, x.endS)
        .map(a => ({ ...a, signalId: mine.get(ids.get(a.signalId)!)! }))
    );
    f.writeContext(x.s.readContext(x.startS - DAY_S, x.endS + DAY_S));
    const d = await asked(f, x.nowS, x.date);
    expect(d.day!.hours).toBe('ok');
    expect(d.prev).toBeNull();
    addsUp(d);
  });
});

/** The parts of the day, asked for apart, are the flows of the day. */
it('energyFinished: the parts of a day add up to its flows', () => {
  const w = reportWorld();
  w.fill(DEC10, 96, k => ({
    ...fixture1(k),
    grid: fixture1(k).grid! + ((k * 53) % 170),
  }));
  const end = DEC10 + DAY_S;
  const whole = energyFinished(w.s, KEYS, DEC10, end);
  expect(whole.parts).toBeUndefined();
  const cuts = [0, 3, 40, 95];
  const e = energyFinished(w.s, KEYS, DEC10, end, undefined, cuts);
  expect(e.flows).toEqual(whole.flows);
  expect(e.parts).toHaveLength(4);
  for (const f of whole.flows) {
    const all = e
      .parts!.flat()
      .filter(p => p.from === f.from && p.to === f.to)
      .reduce((t, p) => t + p.w, 0);
    expect(Math.abs(all - f.w)).toBeLessThanOrEqual(0.5);
  }
  expect(e.batW[0]).toBe(800);
});
