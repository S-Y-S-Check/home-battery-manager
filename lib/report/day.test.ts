import { describe, expect, it } from 'vitest';
import { localDateStart, nextLocalDayStart } from '../db/time';
import type { SqliteStorage } from '../db/sqlite-storage';
import { energyDay } from '../ems/year-energy';
import { energyToday } from '../ems/day-energy';
import { FORECAST_KEY, SHADOW_SOURCE } from '../ems/shadow';
import { TEMP_LOG_KEY } from '../ems/profile-temp';
import { mixShares } from '../view/mix';
import {
  AMS,
  DAY_S,
  dayInput,
  DEC10,
  fixture1,
  KEYS,
  reportWorld,
  type Quarter,
} from '../../test/report-world';
import {
  FORECAST_ROW,
  REPORT_DEVICES,
  reportDay,
  reportDays,
  type ReportDay,
  type ReportDayInput,
} from './day';

const work = (
  s: SqliteStorage,
  over: Partial<ReportDayInput> = {},
  dark?: (a: number, b: number) => boolean
): ReportDay => reportDay(s, dayInput(s, over), AMS, dark)!;
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const useOf = (d: ReportDay, name: string) => d.u.find(u => u[1] === name);
const pct = (parts: Array<[string, number]>): number[] =>
  mixShares(parts.map(([key, v]) => ({ key, v }))).map(p => p.pct);

/** The parts of the row must tell the same story. */
function balanced(d: ReportDay): void {
  const [sh, sb, sg, bh, bg, gh, gb] = d.fl;
  expect(gh + gb).toBeCloseTo(d.gi, 2);
  expect(sg + bg).toBeCloseTo(d.go, 2);
  const devices = sum(d.u.map(u => u[2])) + d.uo[1];
  expect(devices).toBeLessThanOrEqual(sh + bh + gh + 0.01);
  expect(sb).toBeGreaterThanOrEqual(0);
}

describe('fixture 1: a winter day with sun, 10-12-2026', () => {
  const world = () => {
    const w = reportWorld();
    w.fill(DEC10, 96, k => ({ ...fixture1(k), soc: k < 24 ? 30 + k : 54 }));
    return w;
  };
  const prices = Array.from({ length: 96 }, (_, k) => fixture1(k).price);

  it('flows, meter, euros, always-on use and devices', () => {
    const { s } = world();
    const d = work(s, { prices });
    expect(d).toMatchObject({
      v: 2,
      date: '2026-12-10',
      q: 96,
      of: 96,
      fl: [3.6, 1.8, 3.6, 4.2, 0, 6.5, 4.8],
      gi: 11.3,
      go: 3.6,
      eur: [2.79, 0.9],
      eq: 96,
      ek: 11.3,
      base: 400,
      pk: [1200, '00:00'],
      p: [0.2875, 0.2, '00:00', 0.4, '16:00'],
      bm: 1,
      nb: 1,
      uo: [0, 0],
      ex: null,
      t: null,
    });
    expect(useOf(d, 'fridge')!.slice(1)).toEqual(['fridge', 2.4, 0.69]);
    expect(useOf(d, 'dishwasher')!.slice(1)).toEqual(['dishwasher', 0.8, 0.32]);
    balanced(d);
    // House 14,3; everything in = everything out = 24,5.
    const house = d.fl[0] + d.fl[3] + d.fl[5];
    const sun = d.fl[0] + d.fl[1] + d.fl[2];
    const into = d.fl[1] + d.fl[6];
    expect(house).toBeCloseTo(14.3, 9);
    expect(d.gi + sun + d.fl[3]).toBeCloseTo(24.5, 9);
    expect(house + d.go + into).toBeCloseTo(24.5, 9);
    expect(house - 2.4 - 0.8).toBeCloseTo(11.1, 9);
    expect(
      pct([
        ['sun', d.fl[0]],
        ['battery', d.fl[3]],
        ['grid', d.fl[5]],
      ])
    ).toEqual([25, 29, 46]);
    expect(
      pct([
        ['house', d.fl[0]],
        ['battery', d.fl[1]],
        ['grid', d.fl[2]],
      ])
    ).toEqual([40, 20, 40]);
    expect(
      pct([
        ['fridge', 2.4],
        ['dishwasher', 0.8],
        ['rest', house - 3.2],
      ])
    ).toEqual([17, 5, 78]);
  });

  it('the hours of the house and the sun, and the battery', () => {
    const { s } = world();
    const d = work(s, { prices });
    expect(d.h).toEqual([
      ...Array(6).fill(400),
      ...Array(4).fill(500),
      ...Array(6).fill(600),
      ...Array(6).fill(900),
      ...Array(2).fill(450),
    ]);
    expect(d.s).toEqual([
      ...Array(10).fill(0),
      ...Array(6).fill(1500),
      ...Array(8).fill(0),
    ]);
    // In 6 × 0,8 + 6 × 0,3; out 6 × 0,7; idle quarters take exactly
    // 0 W: then it was off, which says nothing about its own use (0.6.9).
    expect(d.b).toEqual({
      in: 6.6,
      out: 4.2,
      pv: 0,
      sb: null,
      s0: 30,
      s1: 54,
      lo: 30,
      hi: 54,
    });
  });

  it('the same numbers as the card of today and the energy per day', () => {
    const { s } = world();
    const d = work(s, { prices });
    const end = DEC10 + DAY_S;
    const today = energyToday(s, KEYS, DEC10, end);
    const kept = energyDay(
      s,
      { ...KEYS, consumed: KEYS.consumed ?? null },
      d.date,
      DEC10,
      end
    );
    expect(d.gi).toBe(kept.gridInKwh);
    expect(d.go).toBe(kept.gridOutKwh);
    expect(today.meter).toEqual({
      importKwh: d.gi,
      exportKwh: d.go,
      houseKwh: 14.3,
    });
    expect(kept.houseKwh).toBeCloseTo(d.fl[0] + d.fl[3] + d.fl[5], 9);
  });

  it('is found back among the context rows, the newest of a date', () => {
    const { s } = world();
    const d = work(s, { prices });
    const row = (value: string, key = 'day') => ({
      ts: DEC10,
      source: 'report:day',
      key,
      value,
    });
    expect(
      reportDays([
        row(JSON.stringify({ ...d, gi: 1 })),
        row(JSON.stringify(d)),
        row('{'),
        row('null'),
        row(JSON.stringify({ ...d, v: 99, date: '2026-12-11' })),
        row(JSON.stringify({ ...d, date: '2026-12-12' }), 'other'),
      ])
    ).toEqual([d]);
  });
});

describe('the counters of the grid meter', () => {
  it('count above the mean power, and the parts still add up', () => {
    const w = reportWorld();
    // Every sunny quarter also took 0,02 kWh that the mean does not show.
    w.fill(DEC10, 96, k =>
      k >= 48 && k < 56
        ? { grid: -500, took: 0.02, gave: 0.145, roof: 1000, sock: 100 }
        : { grid: 400, roof: 0, sock: 100 }
    );
    const prices = Array<number>(96).fill(0.5);
    const d = work(w.s, { prices });
    expect([d.gi, d.go]).toEqual([8.96, 1.16]);
    expect(d.eur).toEqual([4.48, 0.58]);
    balanced(d);
  });

  it('that tell another story leave the means, in flows and euros', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 400, took: 1, roof: 0, sock: 100 }));
    const d = work(w.s, { prices: Array<number>(96).fill(0.5) });
    expect(d.gi).toBe(9.6);
    expect(d.eur).toEqual([4.8, 0]);
    balanced(d);
  });

  it('small powers count too', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 3, took: 1, roof: 0, sock: 0 }));
    const d = work(w.s);
    expect(d.fl[5]).toBe(0.072);
    expect(d.gi).toBe(0.072);
  });
});

describe('clock changes: a price stays with its quarter', () => {
  const change = (date: string) => {
    const startS = localDateStart(date, AMS)!;
    const count = (nextLocalDayStart(startS, AMS) - startS) / 900;
    const w = reportWorld(startS);
    return { ...w, startS, count };
  };

  it('25-10-2026 has 100 quarters; the double hour is averaged', () => {
    const { s, fill, startS, count } = change('2026-10-25');
    expect(count).toBe(100);
    // Hour 02 twice: 1000 W the first time, 200 W the second; and a heater
    // in the last quarter of the day only.
    fill(startS, count, k => ({
      grid: k >= 8 && k < 12 ? 1000 : k >= 12 && k < 16 ? 200 : 100,
      roof: 0,
      sock: 0,
      plugs: { heater: k === 99 ? 100 : 0, early: k === 8 ? 1000 : 0 },
    }));
    const prices = Array.from({ length: count }, (_, k) => k / 1000);
    const d = work(s, { date: '2026-10-25', prices });
    expect([d.q, d.of, d.eq]).toEqual([100, 100, 100]);
    expect(d.h[2]).toBe(600);
    expect(d.h[1]).toBe(100);
    expect(d.h[3]).toBe(100);
    expect(useOf(d, 'heater')!.slice(2)).toEqual([0.025, 0.0025]);
    expect(useOf(d, 'early')!.slice(2)).toEqual([0.25, 0.002]);
    const eur = sum(
      prices.map(
        (p, k) =>
          (p * (k >= 8 && k < 12 ? 1000 : k >= 12 && k < 16 ? 200 : 100)) / 4000
      )
    );
    expect(d.eur![0]).toBeCloseTo(eur, 4);
    expect(d.pk).toEqual([1000, '02:00']);
    expect(d.p!.slice(3)).toEqual([0.099, '23:45']);
    balanced(d);
  });

  it('28-03-2027 has 92 quarters; the hour that is skipped is empty', () => {
    const { s, fill, startS, count } = change('2027-03-28');
    expect(count).toBe(92);
    fill(startS, count, k => ({
      grid: 100,
      roof: 0,
      sock: 0,
      // 03:00 on the clock is the ninth quarter.
      plugs: { heater: k === 8 ? 1000 : 0 },
    }));
    const prices = Array.from({ length: count }, (_, k) => k / 100);
    const d = work(s, { date: '2027-03-28', prices });
    expect([d.q, d.of]).toEqual([92, 92]);
    expect(d.h[2]).toBeNull();
    expect(d.h.filter(x => x === null)).toHaveLength(1);
    expect(useOf(d, 'heater')!.slice(2)).toEqual([0.25, 0.02]);
    expect(d.p!.slice(3)).toEqual([0.91, '23:45']);
    expect(d.gi).toBe(2.3);
  });

  it('the night ends at 06:00 on the clock', () => {
    const { s, fill, startS, count } = change('2027-03-28');
    // From 06:00 (the 21st quarter) the house uses less.
    fill(startS, count, k => ({ grid: k < 20 ? 300 : 50, roof: 0, sock: 0 }));
    expect(work(s, { date: '2027-03-28' }).base).toBe(300);
  });
});

describe('what was not measured', () => {
  const steady = (over: Quarter = {}): Quarter => ({
    grid: 400,
    roof: 0,
    sock: 0,
    plugs: { fridge: 100 },
    ...over,
  });

  it('a quarter without the battery says nothing about the house', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, k => steady(k < 40 ? { sock: null } : {}));
    const d = work(w.s, { prices: Array<number>(96).fill(0.5) });
    expect([d.q, d.of, d.eq]).toEqual([56, 96, 56]);
    expect(d.gi).toBe(5.6);
    expect(d.eur).toEqual([2.8, 0]);
    expect(d.h.slice(0, 11)).toEqual([...Array(10).fill(null), 400]);
    expect(d.base).toBeNull();
    // The fridge as far as the house was measured: 56 × 0,025.
    expect(useOf(d, 'fridge')!.slice(2)).toEqual([1.4, 0.7]);
    balanced(d);
  });

  it('no value of the roof by day: not measured; in the dark: 0 W', () => {
    const quarter = (k: number, gone: (h: number) => boolean): Quarter => ({
      ...fixture1(k),
      ...(gone(k / 4) ? { roof: null } : {}),
    });
    const dark = (startS: number): boolean => {
      const h = (startS - DEC10) / 3600;
      return h < 8 || h >= 17;
    };
    const day = (gone: (h: number) => boolean, over = {}): ReportDay => {
      const w = reportWorld();
      w.fill(DEC10, 96, k => quarter(k, gone));
      return work(w.s, over, dark);
    };
    const whole = day(() => false);
    expect(whole.q).toBe(96);
    // The cloud of the panels down from 10:00 to 16:00: those 24 quarters
    // say nothing about the house, and no 3,6 kWh goes to the grid from
    // nowhere.
    const noon = day(h => h >= 10 && h < 16);
    expect([noon.q, noon.of]).toEqual([72, 96]);
    expect(noon.h.slice(9, 17)).toEqual([500, ...Array(6).fill(null), 900]);
    expect([noon.gi, noon.go]).toEqual([11.3, 0]);
    expect(noon.fl).toEqual([0, 0, 0, 4.2, 0, 6.5, 4.8]);
    balanced(noon);
    // At night a value is not needed.
    expect(day(h => h < 8 || h >= 17)).toEqual({
      ...whole,
      // Signals get their numbers in the order they come.
      u: whole.u.map(u => [expect.any(Number), ...u.slice(1)]),
    });
    // The whole day down: only the dark hours count.
    const w = reportWorld();
    w.fill(DEC10 - DAY_S, 96, fixture1);
    w.fill(DEC10, 96, k => quarter(k, () => true));
    expect(work(w.s, {}, dark).q).toBe(96 - 4 * 9);
    // Panels that were first recorded later that day: 0 W before that.
    const late = reportWorld();
    late.fill(DEC10, 40, k => quarter(k, () => true));
    late.id('roof/measure_power', DEC10 + 10 * 3600);
    late.fill(DEC10 + 40 * 900, 56, k => fixture1(k + 40));
    expect(work(late.s, {}, dark).q).toBe(96);
  });

  it('a day without measurements is a row of nothing', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => steady());
    const d = work(w.s, {
      date: '2026-12-11',
      prices: Array<number>(96).fill(0.5),
    });
    expect(d).toMatchObject({
      q: 0,
      of: 96,
      fl: [0, 0, 0, 0, 0, 0, 0],
      gi: 0,
      go: 0,
      base: null,
      pk: null,
      eur: null,
      eq: 0,
      ek: 0,
      b: null,
      u: [],
      uo: [0, 0],
    });
    expect(d.h).toEqual(Array(24).fill(null));
    expect(d.p).toEqual([0.5, 0.5, '00:00', 0.5, '00:00']);
  });

  it('without a price the kWh count and the euros do not', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => steady());
    const none = work(w.s);
    expect([none.eur, none.eq, none.ek, none.p]).toEqual([null, 0, 0, null]);
    expect(none.gi).toBe(9.6);
    expect(useOf(none, 'fridge')!.slice(2)).toEqual([2.4, null]);
    const half = work(w.s, {
      prices: Array.from({ length: 96 }, (_, k) => (k < 48 ? 0.5 : null)),
    });
    expect([half.eur, half.eq, half.ek]).toEqual([[2.4, 0], 48, 4.8]);
  });

  it('a price below zero stays below zero', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => steady());
    const d = work(w.s, { prices: Array<number>(96).fill(-0.1) });
    expect(d.eur![0]).toBe(-0.96);
    expect(d.p).toEqual([-0.1, -0.1, '00:00', -0.1, '00:00']);
  });

  it('a date that does not exist gives nothing', () => {
    const { s } = reportWorld();
    expect(reportDay(s, dayInput(s, { date: '2026-02-30' }), AMS)).toBeNull();
  });
});

describe('batteries and sun', () => {
  it('a second battery counts from the day it was recorded', () => {
    const w = reportWorld();
    w.id('sock2/measure_power', DEC10 + DAY_S);
    for (const day of [0, 1]) {
      w.fill(DEC10 + day * DAY_S, 96, () => ({
        grid: 1000,
        roof: 0,
        sock: 300,
        cells: 280,
        ...(day === 1 ? { sock2: 200 } : {}),
      }));
    }
    const batteryAcExtra = ['sock2/measure_power', 'never/measure_power'];
    const before = work(w.s, { batteryAcExtra });
    expect([before.nb, before.q, before.fl[5], before.fl[6]]).toEqual([
      1, 96, 16.8, 7.2,
    ]);
    const both = work(w.s, { batteryAcExtra, date: '2026-12-11' });
    expect([both.nb, both.q, both.fl[5], both.fl[6]]).toEqual([2, 96, 12, 12]);
    // The battery itself: only the first one.
    expect(both.b!.in).toBe(7.2);
    balanced(both);
  });

  it('the sun on the battery itself goes into the battery', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, k => ({
      grid: 200,
      roof: 0,
      sock: 0,
      cells: k >= 48 && k < 56 ? 400 : 0,
      dc: k >= 48 && k < 56 ? 400 : 0,
    }));
    const d = work(w.s, { keys: { ...KEYS, pvDc: ['dc/measure_power'] } });
    expect(d.fl).toEqual([0, 0.8, 0, 0, 0, 4.8, 0]);
    expect(d.s[12]).toBe(400);
    expect(d.b!.pv).toBe(0.8);
    balanced(d);
  });

  it('own use of the battery counts as battery; without a meter it is unknown', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 240, roof: 0, sock: 40, cells: 0 }));
    const d = work(w.s);
    expect(d.fl).toEqual([0, 0, 0, 0, 0, 4.8, 0.96]);
    expect(d.b!.sb).toBe(40);
    const own = work(w.s, {
      batteryMeter: false,
      keys: { ...KEYS, batteryAc: ['bat/measure_power'] },
    });
    expect([own.bm, own.b!.sb]).toEqual([0, null]);
  });

  it('sun in the dark does not count', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 300, roof: 200, sock: 0 }));
    const d = work(w.s, {}, () => true);
    expect(d.fl.slice(0, 3)).toEqual([0, 0, 0]);
    expect(d.fl[5]).toBe(7.2);
  });

  it('a night quarter in which the battery started is not the quietest', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 300, roof: 0, sock: 0 }));
    const [p1, sock] = [w.id(KEYS.grid!), w.id('sock/measure_power')];
    // Four quarters look 100 W: the battery began to charge in them.
    w.s.writeAggregates(
      'quarter',
      [4, 5, 6, 7].flatMap(k => [
        w.row(p1, DEC10 + k * 900, 100),
        w.row(sock, DEC10 + k * 900, 0, { min: 0, max: 800 }),
      ])
    );
    const keys = { ...KEYS, consumed: null, returned: null };
    expect(work(w.s, { keys }).base).toBe(300);
  });
});

describe('power fed back', () => {
  const world = (date: string) => {
    const startS = localDateStart(date, AMS)!;
    const w = reportWorld(startS);
    w.fill(startS, 96, k => ({
      grid: k >= 48 && k < 56 ? -1000 : 100,
      roof: k >= 48 && k < 56 ? 1100 : 0,
      sock: 0,
    }));
    return { w, startS };
  };
  const prices = Array<number>(96).fill(0.3);
  const spots = Array.from({ length: 96 }, (_, k) => k / 1000);

  it('is worth the price of its quarter up to the end of net metering', () => {
    const { w } = world('2026-12-31');
    const d = work(w.s, { date: '2026-12-31', prices, spots });
    expect(d.eur).toEqual([0.66, 0.6]);
  });

  it('and what the rule gives per quarter from that date on', () => {
    const { w, startS } = world('2027-01-01');
    const asked: Array<[number | null, number]> = [];
    const d = work(w.s, {
      date: '2027-01-01',
      prices,
      spots,
      worth: {
        at: (spot, tMs) => {
          asked.push([spot, tMs]);
          return spot ?? 0.05;
        },
      },
    });
    // 8 × 0,25 kWh × 0,048 … 0,055.
    expect(d.eur).toEqual([0.66, 0.103]);
    expect(asked[48]).toEqual([0.048, (startS + 48 * 900) * 1000]);
    const fixed = work(w.s, { date: '2027-01-01', prices });
    expect(fixed.eur).toEqual([0.66, 0.1]);
  });
});

describe('devices', () => {
  it('31 of them: 30 by name, the smallest with the others', () => {
    const w = reportWorld();
    const plugs = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => [`plug${i}`, 10 + i])
    );
    w.fill(DEC10, 96, () => ({
      grid: 2000,
      roof: 0,
      sock: 0,
      plugs: { ...plugs, off: 0 },
    }));
    const d = work(w.s, { prices: Array<number>(96).fill(0.3) });
    expect(d.u).toHaveLength(REPORT_DEVICES);
    expect(d.u[0]!.slice(1)).toEqual(['plug30', 0.96, 0.288]);
    expect(d.uo).toEqual([1, 0.24]);
    expect(useOf(d, 'off')).toBeUndefined();
    expect(JSON.stringify(d).length).toBeLessThan(2500);
    balanced(d);
  });

  it('a lamp is marked and never takes more than the plugs leave', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({
      grid: 100,
      roof: 0,
      sock: 0,
      plugs: { fridge: 80, 'lamp:hall': 50 },
    }));
    const d = work(w.s, { prices: Array<number>(96).fill(0.5) });
    expect(useOf(d, 'hall')!.slice(1)).toEqual(['hall', 0.48, 0.24, 1]);
    expect(useOf(d, 'fridge')).toHaveLength(4);
    balanced(d);
  });
});

describe('forecast and temperature', () => {
  it('come from what was kept for that date', () => {
    const w = reportWorld();
    w.fill(DEC10, 96, () => ({ grid: 100, roof: 0, sock: 0 }));
    const row = (date: string, roof: unknown, dc: unknown) => ({
      ts: DEC10 + 1500,
      source: SHADOW_SOURCE,
      key: FORECAST_KEY,
      value: JSON.stringify({ date, roof, dc }),
    });
    w.s.writeContext([
      row('2026-12-10', [400], []),
      row('2026-12-10', [0, 1000, 2000], [0, 200, 0]),
      row('2026-12-09', [9000], []),
      { ...row('2026-12-10', 'x', null) },
    ]);
    w.s.setMeta(
      TEMP_LOG_KEY,
      JSON.stringify({ v: 1, past: null, d: { '2026-12-10': 6.4 } })
    );
    expect(work(w.s)).toMatchObject({ ex: 0.8, t: 6.4 });
    expect(FORECAST_ROW).toEqual({ source: SHADOW_SOURCE, key: FORECAST_KEY });
  });
});
