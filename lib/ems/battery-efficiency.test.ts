import { describe, expect, it } from 'vitest';
import { localDateStart, nextLocalDayStart } from '../db/time';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { Roles } from '../roles/roles';
import {
  EFF_FILL_DAYS,
  EFF_SOURCE,
  EFF_VERSION,
  effBatteries,
  effDay,
  efficiencyView,
  effTrips,
  effWindow,
  etaEach,
  fillEffDays,
  keptEffDays,
  type EffDay,
  type EffPlan,
  type EffQuarter,
  type EffSums,
} from './battery-efficiency';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const PLAN: EffPlan = {
  etaC: 0.91,
  etaD: 0.91,
  etaDC: 0.95,
  ownW: 37,
  capKwh: 7.2,
};

const sums = (over: Partial<EffSums>): EffSums => ({
  in: 0,
  out: 0,
  pv: 0,
  rest: 0,
  hRest: 0,
  hChg: 0,
  hDis: 0,
  hGap: 0,
  // 0.6.9: every quarter standing still says what the battery draws.
  idle: over.rest ?? 0,
  hIdle: over.hRest ?? 0,
  ...over,
});

/**
 * A battery as the planner sees it: η each way, the stand-by at the socket
 * in every quarter. `w` per quarter: what goes into (+) or out of the house
 * side, without the stand-by.
 */
function simulate(
  date: string,
  w: readonly number[],
  o: { eta: number; ownW: number; kwh: number; sunW?: number }
): { quarters: EffQuarter[]; kwh: number } {
  const startS = localDateStart(date, AMS)!;
  let kwh = o.kwh;
  const pct = (): number => Math.round((kwh / 7.2) * 100);
  const quarters = w.map((p, i): EffQuarter => {
    const soc0 = pct();
    // The last bit of charging stops at full.
    const room = (7.2 - kwh) * 4000;
    const chg = p > 0 ? Math.min(p, room / o.eta) : 0;
    const dis = p < 0 ? -p : 0;
    kwh += (chg * o.eta - dis / o.eta) / 4000;
    kwh += ((o.sunW ?? 0) * 0.95) / 4000;
    return {
      ts: startS + i * 900,
      acW: chg - dis + o.ownW,
      pvW: o.sunW ?? null,
      soc0,
      soc1: pct(),
    };
  });
  return { quarters, kwh };
}

/** Hours of one power, as quarters. */
const h = (hours: number, w: number): number[] =>
  Array.from({ length: hours * 4 }, () => w);

describe('battery efficiency from full to full (0.4.27)', () => {
  it('finds the η of the measured December trips (analysis 15-12)', () => {
    // 4-12 06:20 → 7-12 03:52.
    const trip = sums({
      in: 14.293,
      out: 9.98,
      pv: 0.199,
      hRest: 40,
      hChg: 8.2,
      hDis: 21.3,
    });
    expect(etaEach(trip, 37, 0.95)).toBeCloseTo(0.92, 3);
    // 7-12 → 9-12, 30 % to 30 %.
    const other = sums({
      in: 12.076,
      out: 9.183,
      pv: 0.166,
      hRest: 20,
      hChg: 7.5,
      hDis: 20.5,
    });
    expect(etaEach(other, 37, 0.95)).toBeCloseTo(0.941, 3);
  });

  it('depends on the stand-by of the plan, not on a fixed one', () => {
    const trip = sums({ in: 14.293, out: 9.98, hRest: 48.2, hDis: 21.3 });
    expect(etaEach(trip, 25, 0.95)!).toBeLessThan(etaEach(trip, 37, 0.95)!);
  });

  it('gives no value when nothing or the impossible was measured', () => {
    expect(etaEach(sums({}), 37, 0.95)).toBeNull();
    expect(etaEach(sums({ in: 5, hRest: 20 }), 37, 0.95)).toBeNull();
    // More out than in: a wrong meter or sun that was not recorded.
    expect(etaEach(sums({ in: 5, out: 9 }), 37, 0.95)).toBeNull();
  });

  it('finds back the η it simulated, over a day border and with sun', () => {
    const a = simulate(
      '2026-12-04',
      [...h(6, 1600), ...h(2, 0), ...h(16, -300)],
      { eta: 0.93, ownW: 37, kwh: 4, sunW: 20 }
    );
    const b = simulate(
      '2026-12-05',
      [...h(5, 1600), ...h(3, 0), ...h(16, -300)],
      { eta: 0.93, ownW: 37, kwh: a.kwh, sunW: 20 }
    );
    const days = [
      effDay('2026-12-04', a.quarters),
      effDay('2026-12-05', b.quarters),
    ];
    expect(days[0]!.full).toHaveLength(1);
    const trips = effTrips(days, 37, 0.95);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.eta!).toBeCloseTo(0.93, 2);
    // The sums of the trip run from full to full, not per day.
    const hours = trips[0]!.sums;
    expect(hours.hRest + hours.hChg + hours.hDis).toBeCloseTo(
      (trips[0]!.toS - trips[0]!.fromS) / 3600,
      6
    );
  });

  it('keeps what a day needs in a small row', () => {
    const a = simulate('2026-12-04', [...h(8, 1600), ...h(16, -300)], {
      eta: 0.93,
      ownW: 37,
      kwh: 4,
    });
    const day = effDay('2026-12-04', a.quarters);
    expect(day.v).toBe(EFF_VERSION);
    expect([day.soc0, day.soc1]).toEqual([56, expect.any(Number)]);
    expect(day.tot.hRest + day.tot.hChg + day.tot.hDis).toBe(24);
    expect(JSON.stringify(day).length).toBeLessThan(400);
  });

  it('runs a small trip on to the next time it is full', () => {
    const full = (ts: number, at: Partial<EffSums>) => ({ ts, at: sums(at) });
    const day = (date: string, over: Partial<EffDay>): EffDay => ({
      v: EFF_VERSION,
      date,
      tot: sums({}),
      soc0: 100,
      soc1: 100,
      full: [],
      ...over,
    });
    const days = [
      day('2026-12-04', {
        full: [full(1000, { in: 2 }), full(2000, { in: 3, out: 0.5, hDis: 1 })],
        tot: sums({ in: 3, out: 3.5, hDis: 10 }),
      }),
      day('2026-12-05', {
        full: [full(90_000, { in: 4.5, hChg: 3 })],
        tot: sums({ in: 4.5, hChg: 3, hRest: 21 }),
      }),
    ];
    const t = effTrips(days, 37, 0.95);
    // Not 1000 → 2000 (0.5 kWh), but 1000 → 90 000.
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ fromS: 1000, toS: 90_000 });
    expect(t[0]!.sums).toMatchObject({ in: 5.5, out: 3.5, hDis: 10, hChg: 3 });
  });

  it('breaks at a missing day and gives no value after a gap', () => {
    const mk = (date: string, gap: number): EffDay => ({
      v: EFF_VERSION,
      date,
      tot: sums({ in: 5, out: 4, hChg: 4, hDis: 12, hRest: 8, hGap: gap }),
      soc0: 100,
      soc1: 100,
      full: [
        {
          ts: localDateStart(date, AMS)! + 3600,
          at: sums({ hRest: 1 }),
        },
      ],
    });
    expect(
      effTrips([mk('2026-12-04', 0), mk('2026-12-06', 0)], 37, 0.95)
    ).toEqual([]);
    const t = effTrips([mk('2026-12-04', 2), mk('2026-12-05', 0)], 37, 0.95);
    expect(t.map(x => x.eta)).toEqual([null]);
    const v = efficiencyView(
      [mk('2026-12-04', 2), mk('2026-12-05', 0), mk('2026-12-06', 0)],
      PLAN,
      AMS
    );
    expect(v.skipped).toBe(1);
    expect(v.trips).toHaveLength(1);
  });

  it('counts a quarter without the meter as a gap, also in 23 hours', () => {
    const quarters = simulate('2026-03-29', h(23, 0), {
      eta: 0.93,
      ownW: 37,
      kwh: 4,
    }).quarters;
    quarters[5]!.acW = null;
    const day = effDay('2026-03-29', quarters);
    expect(day.tot.hGap).toBe(0.25);
    expect(day.tot.hRest).toBe(22.75);
  });

  it('takes the middle of the last five trips, else four weeks', () => {
    const day = (date: string, outKwh: number, full: boolean): EffDay => ({
      v: EFF_VERSION,
      date,
      tot: sums({
        in: 6,
        out: outKwh,
        rest: 0.29,
        hChg: 4,
        hDis: 12,
        hRest: 8,
      }),
      soc0: full ? 100 : 50,
      soc1: full ? 100 : 50,
      full: full
        ? [{ ts: localDateStart(date, AMS)! + 3600, at: sums({ hRest: 1 }) }]
        : [],
    });
    const dates = Array.from(
      { length: 28 },
      (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`
    );
    // One odd trip among five does not move the number.
    const trips = efficiencyView(
      dates
        .slice(0, 7)
        .map((d, i) => day(d, [4.4, 4.4, 4.4, 5, 4.4, 4.4, 4.4][i]!, true)),
      PLAN,
      AMS
    );
    expect(trips.trips).toHaveLength(6);
    expect(trips.measured).toMatchObject({ by: 'trips', n: 5 });
    expect(trips.measured!.rtePct).toBe(trips.trips[0]!.rtePct);
    expect(trips.plan).toEqual({
      etaCPct: 91,
      etaDPct: 91,
      rtePct: 82.8,
      ownW: 37,
    });
    expect(trips.trips[0]!.from).toEqual({ date: '2026-11-06', hm: '01:00' });
    expect(trips.restW).toBe(36);
    // Where the difference went adds up.
    const t = trips.trips[0]!;
    expect(t.inKwh + t.pvKwh - t.outKwh).toBeCloseTo(
      t.standbyKwh + t.lossKwh,
      1
    );
    // Never full: the last four weeks together, with enough through it.
    const weeks = dates.map(d => day(d, 4.4, false));
    expect(efficiencyView(weeks, PLAN, AMS).measured).toMatchObject({
      by: 'window',
      n: 28,
      etaPct: trips.measured!.etaPct,
    });
    expect(effWindow(weeks.slice(0, 5), PLAN)).toBeNull();
    expect(efficiencyView(weeks.slice(0, 5), PLAN, AMS)).toMatchObject({
      measured: null,
      trips: [],
    });
  });

  it('knows the batteries with a meter of their own', () => {
    expect(effBatteries(null)).toEqual([]);
    const ref = (deviceId: string) => ({
      deviceId,
      capability: 'measure_power',
    });
    const roles = {
      current: { pv_dc: [ref('pv')], 'battery_meter:bat': [ref('socket')] },
      history: [],
    } as unknown as Roles;
    expect(effBatteries(roles)).toEqual([
      {
        batteryId: 'bat',
        keys: {
          meter: 'socket/measure_power',
          soc: 'bat/measure_battery',
          pv: ['pv/measure_power'],
        },
      },
    ]);
  });

  it('works finished days out once, fourteen per call, and keeps them', () => {
    const s = new SqliteStorage(sqlite, null);
    const def = (key: string): SignalDef => ({
      key,
      deviceId: key.split('/')[0]!,
      capability: key.split('/')[1]!,
      deviceName: key,
      title: key,
      units: 'W',
      kind: 'gauge',
    });
    const first = localDateStart('2026-11-20', AMS)!;
    const meter = s.ensureSignal(def('socket/measure_power'), first);
    const soc = s.ensureSignal(def('bat/measure_battery'), first + 60);
    const keys = {
      meter: 'socket/measure_power',
      soc: 'bat/measure_battery',
      pv: ['pv/measure_power'], // never recorded: no sun
    };
    const agg = (
      signalId: number,
      ts: number,
      from: number,
      to: number,
      n = 15
    ): Aggregate => ({
      signalId,
      ts,
      n,
      mean: (from + to) / 2,
      min: Math.min(from, to),
      max: Math.max(from, to),
      first: from,
      last: to,
      delta: null,
      rise: null,
    });
    // Every day the same: 5 h charging, 3 h still at 100 %, 16 h out.
    for (let d = first; ; d = nextLocalDayStart(d, AMS)) {
      if (d >= localDateStart('2026-12-07', AMS)!) break;
      const rows: Aggregate[] = [];
      for (let q = 0; q < 96; q++) {
        const w = q < 20 ? 1200 : q < 32 ? 37 : -263;
        const pct = q < 20 ? 30 + q * 3.5 : q < 32 ? 100 : 100 - (q - 31);
        // One quarter with too few minutes is a gap.
        rows.push(agg(meter, d + q * 900, w, w, q === 50 ? 3 : 15));
        rows.push(agg(soc, d + q * 900, pct, pct));
      }
      s.writeAggregates('quarter', rows);
    }
    // Kept by an older version, or damaged: worked out all the same.
    const row = (date: string, value: string) => ({
      ts: localDateStart(date, AMS)!,
      source: EFF_SOURCE,
      key: 'bat',
      value,
    });
    s.writeContext([
      row('2026-12-01', JSON.stringify({ v: 0, date: '2026-12-01' })),
      row('2026-12-02', '{oops'),
    ]);
    const fill = (): number => fillEffDays(s, 'bat', keys, '2026-12-07', AMS);
    expect([fill(), fill(), fill()]).toEqual([EFF_FILL_DAYS, 3, 0]);
    const days = keptEffDays(s, 'bat', first, first + 30 * 86400);
    expect(days.map(d => d.date).slice(0, 2)).toEqual([
      '2026-11-20',
      '2026-11-21',
    ]);
    expect(days).toHaveLength(17);
    expect(days[3]!.tot).toMatchObject({ hGap: 0.25, hRest: 3, hChg: 5 });
    expect(days[3]!.full).toHaveLength(1);
    const view = efficiencyView(days, PLAN, AMS);
    expect(view.trips).toHaveLength(16);
    expect(view.trips[0]!.to).toEqual({ date: '2026-12-06', hm: '05:15' });
    // Without the meter recorded there is nothing to work out.
    expect(
      fillEffDays(s, 'bat', { ...keys, meter: 'x/y' }, '2026-12-07', AMS)
    ).toBe(0);
    s.close();
  });
});
