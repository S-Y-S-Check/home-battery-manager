import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import { META } from '../recorder/summarizer';
import {
  energyAgainFrom,
  ENERGY_PER_RUN,
  energyDay,
  fillEnergyDays,
  energyDays,
  ENERGY_META,
  type YearEnergyKeys,
} from './year-energy';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const DAY_S = 86400;
/** Thursday 31-12-2026, 00:00 local. */
const DEC31 = Date.parse('2026-12-30T23:00:00Z') / 1000;

const KEYS: YearEnergyKeys = {
  grid: 'p1/measure_power',
  consumed: 'p1/meter_power.consumed',
  returned: 'p1/meter_power.returned',
  pvAc: ['roof/measure_power'],
  pvDc: ['dc/measure_power'],
  batteryAc: ['sock/measure_power'],
  cells: null,
};

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: null,
    kind: capability.startsWith('meter') ? 'counter' : 'gauge',
  };
}

function world(firstS = DEC31) {
  const s = new SqliteStorage(sqlite, null);
  const id = Object.fromEntries(
    [
      KEYS.grid!,
      KEYS.consumed!,
      KEYS.returned!,
      ...KEYS.pvAc,
      ...KEYS.pvDc,
      ...KEYS.batteryAc,
    ].map(k => [
      k.split('/')[0]! + k.slice(-3),
      s.ensureSignal(signal(k), firstS),
    ])
  );
  const row = (
    signalId: number,
    ts: number,
    mean: number,
    over: Partial<Aggregate> = {}
  ): Aggregate => ({
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
    ...over,
  });
  /**
   * A day: 400 W from the grid, the socket takes 100 W (the house 300 W); at
   * noon two hours of 1 kW roof sun: 500 W to the grid, the house 400 W.
   */
  const fill = (
    dayS: number,
    skip: (slot: number) => boolean = () => false
  ) => {
    const rows: Aggregate[] = [];
    let taken = 1000 + (dayS - DEC31) / 1000;
    let back = 50 + (dayS - DEC31) / 10_000;
    for (let k = 0; k < 96; k++) {
      const ts = dayS + k * 900;
      const sun = k >= 48 && k < 56;
      // Every sunny quarter also took 0,02 kWh that the mean does not show.
      const inKwh = sun ? 0.02 : 0.1;
      const outKwh = sun ? 0.145 : 0;
      const counter = (last: number, delta: number) => ({
        first: last - delta,
        last,
        delta,
        rise: delta,
      });
      taken += inKwh;
      back += outKwh;
      if (skip(k)) continue;
      rows.push(
        row(id['p1wer']!, ts, sun ? -500 : 400),
        row(id['p1med']!, ts, 0, counter(taken, inKwh)),
        row(id['p1ned']!, ts, 0, counter(back, outKwh)),
        row(id['roofwer']!, ts, sun ? 1000 : 0),
        row(id['dcwer']!, ts, sun ? 200 : 0),
        row(id['sockwer']!, ts, 100)
      );
    }
    s.writeAggregates('quarter', rows);
  };
  return { s, fill, id, row };
}

describe('the energy of a finished day (0.4.29)', () => {
  it('the grid from the counters, and the numbers add up', () => {
    const { s, fill } = world();
    fill(DEC31);
    const d = energyDay(s, KEYS, '2026-12-31', DEC31, DEC31 + DAY_S);
    expect(d).toEqual({
      v: 2,
      date: '2026-12-31',
      quarters: 96,
      of: 96,
      // Roof 2 kWh + the battery's own panels 0,4 kWh.
      sunKwh: 2.4,
      // 8 × 0,125 kWh by the mean, 8 × 0,02 more by the counter.
      sunOutKwh: 1.16,
      gridInKwh: 8.96, // 88 × 0,1 + 8 × 0,02
      gridOutKwh: 1.16, // 8 × 0,145
      batteryInKwh: 2.4,
      batteryOutKwh: 0,
      batteryDcKwh: 0.4,
      houseKwh: 7.4,
    });
    // The house = grid + roof − battery.
    expect(
      d.gridInKwh - d.gridOutKwh + 2 - d.batteryInKwh + d.batteryOutKwh
    ).toBeCloseTo(d.houseKwh, 9);
  });

  it('without counters the mean power counts', () => {
    const { s, fill } = world();
    fill(DEC31);
    const d = energyDay(
      s,
      { ...KEYS, consumed: null, returned: null },
      '2026-12-31',
      DEC31,
      DEC31 + DAY_S
    );
    expect(d).toMatchObject({
      gridInKwh: 8.8,
      gridOutKwh: 1,
      sunOutKwh: 1,
      houseKwh: 7.4,
    });
  });

  it('hours without the app: the rest of the day still counts', () => {
    const { s, fill } = world();
    fill(DEC31, k => k < 40);
    const d = energyDay(s, KEYS, '2026-12-31', DEC31, DEC31 + DAY_S);
    expect(d.quarters).toBe(56);
    expect(d.gridInKwh).toBeCloseTo(48 * 0.1 + 0.16, 6);
  });

  it('a day with nothing measured is a day of zeros', () => {
    const { s } = world();
    const d = energyDay(s, KEYS, '2026-12-31', DEC31, DEC31 + DAY_S);
    expect(d).toMatchObject({ quarters: 0, houseKwh: 0, gridInKwh: 0 });
  });
});

describe('the days that are kept', () => {
  const at = (iso: string): number => Date.parse(iso) / 1000;
  const JAN1 = DEC31 + DAY_S;
  const year = (s: SqliteStorage): string[] =>
    energyDays(s.readContextFor(['energy:day'], 0, 2e9)).map(d => d.date);

  it('a few per call, back to the first day recorded, each once', () => {
    const { s, fill } = world(DEC31 - 5 * DAY_S + 70_000); // 26-12, evening
    for (let d = -5; d <= 0; d++) fill(DEC31 + d * DAY_S);
    const now = at('2027-01-01T00:05:00Z');
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(ENERGY_PER_RUN);
    expect(year(s)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(2);
    expect(year(s)[0]).toBe('2026-12-26');
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(0);
    // The same numbers for every (equal) day; small rows.
    const rows = s.readContextFor(['energy:day'], 0, 2e9);
    expect(rows).toHaveLength(6);
    expect(Math.max(...rows.map(r => r.value!.length))).toBeLessThan(260);
  });

  // 0.7.2: after "Vervangen door…": what the new meter measured since then.
  it('from a date on once more, and the newest row of a day counts', () => {
    const { s, fill } = world(DEC31 - 2 * DAY_S);
    fill(DEC31 - 2 * DAY_S);
    fill(DEC31 - DAY_S, slot => slot >= 40);
    fill(DEC31, () => true);
    const now = JAN1 + 9 * 3600;
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(3);
    const quarters = (): number[] =>
      energyDays(s.readContextFor(['energy:day'], 0, 2e9)).map(d => d.quarters);
    expect(quarters()).toEqual([96, 40, 0]);
    // The new plug was there all the time: its quarters are of this one now.
    fill(DEC31 - DAY_S, slot => slot < 40);
    fill(DEC31);
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(0);
    energyAgainFrom(s, '2026-12-30');
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(2);
    expect(quarters()).toEqual([96, 96, 96]);
    // Nothing was worked out from there on, or not at all: nothing to do.
    const mark = s.getMeta(ENERGY_META);
    energyAgainFrom(s, '2027-01-01');
    expect(s.getMeta(ENERGY_META)).toBe(mark);
    energyAgainFrom(s, '2026-12-01');
    expect(fillEnergyDays(s, KEYS, now, AMS)).toBe(3);
    expect(quarters()).toEqual([96, 96, 96]);
  });

  it('waits for the last quarter of yesterday', () => {
    const { s, fill } = world();
    fill(DEC31);
    s.setMeta(META.quarterNext, String(JAN1 - 900));
    expect(fillEnergyDays(s, KEYS, JAN1 + 90, AMS)).toBeNull();
    s.setMeta(META.quarterNext, String(JAN1));
    expect(fillEnergyDays(s, KEYS, JAN1 + 90, AMS)).toBe(1);
  });

  it('from February on only the days of this year', () => {
    const { s } = world(DEC31 - 2 * DAY_S);
    const feb = at('2027-02-01T09:00:00Z');
    while (fillEnergyDays(s, KEYS, feb, AMS) === ENERGY_PER_RUN);
    expect(year(s)[0]).toBe('2027-01-01');
    expect(year(s)).toHaveLength(31);
  });

  it('after days without the app: first up to yesterday', () => {
    const { s } = world(DEC31 - 2 * DAY_S);
    const jan = (d: number) => at(`2027-01-0${d}T09:00:00Z`);
    expect(fillEnergyDays(s, KEYS, jan(1), AMS)).toBe(3);
    expect(fillEnergyDays(s, KEYS, jan(2), AMS)).toBe(1);
    // Off from the 2nd to the 8th.
    expect(fillEnergyDays(s, KEYS, jan(8), AMS)).toBe(ENERGY_PER_RUN);
    expect(fillEnergyDays(s, KEYS, jan(8), AMS)).toBe(2);
    expect(year(s)).toHaveLength(10);
    expect(JSON.parse(s.getMeta(ENERGY_META)!)).toEqual({
      v: 2,
      from: '2026-12-29',
      to: '2027-01-07',
    });
    // A damaged mark: all again, each date still once.
    s.setMeta(ENERGY_META, '{');
    while (fillEnergyDays(s, KEYS, jan(8), AMS) === ENERGY_PER_RUN);
    expect(year(s)).toHaveLength(10);
  });

  // 0.7.2: a back-up was put back; the days of now came along with `mg`.
  describe('a day that came in beside a back-up', () => {
    const again = (over: object, quarters: number, keys = KEYS) => {
      const { s, fill } = world();
      fill(DEC31, k => k >= quarters);
      s.setMeta(META.quarterNext, String(DEC31 + DAY_S));
      s.writeContext([
        {
          ts: DEC31,
          source: 'energy:day',
          key: 'day',
          value: JSON.stringify({
            v: 2,
            date: '2026-12-31',
            quarters: 90,
            houseKwh: 12.5,
            ...over,
          }),
        },
      ]);
      fillEnergyDays(s, keys, DEC31 + DAY_S + 600, AMS);
      const rows = s.readContextFor(['energy:day'], 0, 4e9);
      return { day: energyDays(rows)[0]!, meta: s.getMeta(ENERGY_META) };
    };
    it('stays when the meters of now know less of it, and is done', () => {
      const { day, meta } = again({ mg: 1 }, 40);
      expect(day).toMatchObject({ quarters: 90, houseKwh: 12.5, mg: 1 });
      expect(JSON.parse(meta!)).toMatchObject({ to: '2026-12-31' });
    });
    it('is worked out again when they know as much', () => {
      const { day } = again({ mg: 1 }, 90);
      expect(day.quarters).toBe(90);
      expect(day.houseKwh).not.toBe(12.5);
      expect(day.mg).toBeUndefined();
    });
    it('stays when a meter of now is newer than that day; an empty one does not', () => {
      const keys = { ...KEYS, pvAc: ['later/measure_power'] };
      expect(again({ mg: 1 }, 90, keys).day).toMatchObject({
        quarters: 90,
        houseKwh: 12.5,
        mg: 1,
      });
      expect(again({ mg: 1, quarters: 0 }, 40, keys).day.quarters).toBe(40);
    });
    it('any other day is worked out again, whatever it said', () => {
      expect(again({}, 40).day.quarters).toBe(40);
    });
  });

  it('without a grid meter there is nothing to keep', () => {
    const { s } = world();
    expect(fillEnergyDays(s, { ...KEYS, grid: null }, JAN1, AMS)).toBe(0);
  });
});
