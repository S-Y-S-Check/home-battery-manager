import { describe, expect, it } from 'vitest';
import {
  AMS,
  DAY_S,
  DEC10,
  KEYS,
  reportWorld,
  type Quarter,
} from '../../test/report-world';
import { readApplianceSettings } from '../ems/appliances';
import { readLampSettings } from '../ems/lamps';
import { REPORT_META, REPORT_VERSION, reportDays } from '../report/day';
import {
  fillReportDay,
  reportAgainFrom,
  reportRange,
  type ReportFill,
  type ReportFrom,
} from '../report/keeper';
import { dailyBalance } from '../roles/battery-balance';
import {
  BALANCE_SOURCE,
  fillDays,
  keptDates,
  keptDays,
} from '../roles/battery-periods';
import { effDay, measuredRestW, type EffQuarter } from './battery-efficiency';
import { energyFinished, energyToday } from './day-energy';
import { energyDay, energyDays, fillEnergyDays } from './year-energy';
import { yearOverview, yearReportText } from './year-overview';

/**
 * 0.6.9: hours without the battery's meter, without the battery itself, or
 * without both: the same answer on every place. A made-up day: the house
 * uses 300 W; from 02:00 to 04:00 the battery charges with 2000 W.
 */

const YEAR = { ...KEYS, consumed: KEYS.consumed!, returned: KEYS.returned };
const BAT = {
  meter: 'sock/measure_power',
  battery: 'bat/measure_power',
  soc: 'bat/measure_battery',
  pv: [] as string[],
};
type Gone = (k: number) => Partial<Quarter>;
const charging = (k: number): boolean => k >= 8 && k < 16;
function day(gone: Gone = () => ({})) {
  const w = reportWorld();
  w.fill(DEC10, 96, k => ({
    grid: 300 + (charging(k) ? 2000 : 36),
    roof: 0,
    sock: charging(k) ? 2000 : 36,
    cells: charging(k) ? 1800 : 0,
    soc: k < 8 ? 20 : charging(k) ? 20 + (k - 7) * 6 : 68,
    ...gone(k),
  }));
  return w.s;
}
const NOON = DEC10 + DAY_S;
const sum = (l: ReadonlyArray<number | null>): number =>
  l.reduce<number>((s, x) => s + (x ?? 0), 0);

/** The house and what came from the grid, as each place says it (kWh). */
function places(s: ReturnType<typeof day>) {
  const today = energyToday(s, KEYS, DEC10, NOON);
  const report = energyFinished(s, KEYS, DEC10, NOON);
  const year = energyDay(s, YEAR, '2026-12-10', DEC10, NOON);
  return {
    house: [
      today.meter!.houseKwh,
      sum(report.houseW) / 4000,
      year.houseKwh,
    ].map(x => Number(x.toFixed(2))),
    grid: [today.meter!.importKwh, sum(report.inKwh), year.gridInKwh].map(x =>
      Number(x.toFixed(2))
    ),
    missing: [today.missing, (year.of ?? 0) - year.quarters],
  };
}
const all = (x: number): number[] => [x, x, x];

describe('a quarter without the meter of the battery', () => {
  const twoHours: Gone = k => (charging(k) ? { sock: null } : {});

  it('the whole day: 7,2 kWh for the house on every place', () => {
    const p = places(day());
    expect(p.house).toEqual(all(7.2));
    expect(p.grid).toEqual(all(11.99));
    expect(p.missing).toEqual([0, 0]);
  });

  it('then its own reading counts: never the battery as 0 W', () => {
    // 200 W of 2000 W is lost on the way in: ◐ 0,4 kWh for the house, not 4.
    const p = places(day(twoHours));
    expect(p.house).toEqual(all(7.6));
    expect(p.grid).toEqual(all(11.99));
    expect(p.missing).toEqual([0, 0]);
  });

  it('less its own sun, which went into the cells too', () => {
    // 500 W of its own panels in the 1800 W: 1300 W came over the plug.
    const s = day(k => (charging(k) ? { sock: null, dc: 500 } : { dc: 0 }));
    const keys = { ...KEYS, pvDc: ['dc/measure_power'] };
    const house = (energyFinished(s, keys, DEC10, NOON).houseW ?? [])
      .filter((_w, k) => charging(k))
      .map(w => Math.round(w!));
    expect(house).toEqual(Array(8).fill(2300 - 1300));
  });

  it('without both, those hours are in no number, and it says how many', () => {
    const p = places(
      day(k => (charging(k) ? { sock: null, cells: null } : {}))
    );
    expect(p.house).toEqual(all(6.6)); // 22 hours of 300 W
    expect(p.grid).toEqual(all(7.39)); // and what they took from the grid
    expect(p.missing).toEqual([8, 8]);
  });

  it('the year says the hours that are missing', () => {
    const s = day(k => (charging(k) ? { sock: null, cells: null } : {}));
    const d = energyDay(s, YEAR, '2026-12-10', DEC10, NOON);
    const days = Array.from({ length: 8 }, (_, k) => ({
      ...d,
      date: `2026-12-${String(10 + k)}`,
    }));
    const o = yearOverview(2026, days, [])!;
    expect(o.energy!.missingH).toBe(16);
    expect(yearReportText(o)).toContain('ontbreekt samen 16 uur');
    expect(yearReportText(o, 'en')).toContain('16 hours are missing');
    const whole = yearOverview(
      2026,
      days.map(x => ({ ...x, quarters: 96 })),
      []
    )!;
    expect(yearReportText(whole)).not.toContain('ontbreekt samen');
  });
});

describe('the balance of the battery', () => {
  const balance = (s: ReturnType<typeof day>) =>
    dailyBalance(s, BAT, DEC10, NOON, AMS, 7.2)[0]!;

  it('its meter counts while the battery does not answer', () => {
    const whole = balance(day());
    const away = balance(
      day(k => (charging(k) ? { cells: null, soc: null } : {}))
    );
    expect(whole.meterInKwh).toBeCloseTo(4 + 22 * 0.036, 3);
    expect(away.meterInKwh).toBe(whole.meterInKwh);
    expect(away.quarters).toBe(96);
    expect(away.efficiency).toBe(whole.efficiency);
    // What it says itself is only what it said.
    expect(away.batteryInKwh).toBe(0);
    expect(whole.batteryInKwh).toBeCloseTo(3.6, 3);
  });

  it('the stand-by: not with its own sun, and not while it is off', () => {
    const sun = reportWorld();
    sun.fill(DEC10, 96, k => ({
      grid: 336,
      roof: 0,
      // From 10:00 full: 200 W of its own sun goes straight to the house;
      // from 20:00 switched off.
      sock: k < 40 ? 36 : k < 80 ? -150 : 0,
      dc: k >= 40 && k < 80 ? 200 : 0,
      cells: 0,
      soc: 100,
    }));
    const [d] = dailyBalance(
      sun.s,
      { ...BAT, pv: ['dc/measure_power'] },
      DEC10,
      NOON,
      AMS,
      7.2
    );
    expect(d!.standbyW).toBe(36);
  });

  it('days of before are done again, and count until then', () => {
    const s = day(k => (charging(k) ? { cells: null } : {}));
    s.writeContext([
      {
        ts: DEC10,
        source: BALANCE_SOURCE,
        key: 'bat',
        value: JSON.stringify({ date: '2026-12-10', quarters: 88 }),
      },
    ]);
    const kept = keptDays(s, 'bat', DEC10, NOON);
    expect(kept).toHaveLength(1);
    expect([...keptDates(kept)]).toEqual([]);
    const fill = () =>
      fillDays(
        s,
        BAT,
        'bat',
        keptDates(keptDays(s, 'bat', DEC10, NOON)),
        '2026-12-11',
        '2026-12-10',
        AMS
      );
    expect(fill()[0]).toMatchObject({ v: 2, quarters: 96, meterInKwh: 4.792 });
    expect(fill()).toEqual([]);
  });
});

describe('what the battery draws standing still (Inzicht, Accu)', () => {
  const quarters = (acW: number, pvW: number, n: number): EffQuarter[] =>
    Array.from({ length: n }, (_, k) => ({
      ...{ ts: DEC10 + k * 900, acW, pvW, soc0: 100, soc1: 100 },
    }));

  it('leaves out own sun and a battery that is off; the trips do not', () => {
    const d = effDay('2026-12-10', [
      ...quarters(36, 0, 60),
      ...quarters(-60, 100, 20),
      ...quarters(0, 0, 16),
    ]);
    expect(d.tot).toMatchObject({ hRest: 24, hIdle: 15, idle: 0.54 });
    expect(measuredRestW([d, d])).toBe(36);
    // Under 24 hours that say something: no number.
    expect(measuredRestW([d])).toBeNull();
  });
});

describe('kept days after an update', () => {
  const FROM = {
    learnKeys: {
      gridPower: KEYS.grid,
      consumed: KEYS.consumed!,
      returned: KEYS.returned!,
      pvAc: KEYS.pvAc,
      batteryAc: KEYS.batteryAc,
    },
    dcKeys: [],
    batteryId: 'bat',
    batteryMeter: true,
    classes: new Map(),
    exclude: new Set(['p1', 'roof', 'sock', 'bat']),
    priceKey: null,
  } as unknown as ReportFrom;
  const NOW = DEC10 + 4 * DAY_S + 600;
  const fill: ReportFill = {
    nowS: NOW,
    timeZone: AMS,
    appliances: readApplianceSettings(undefined),
    lamps: readLampSettings(undefined),
    salderingEnd: '2027-01-01',
    worth: { at: () => 0.05 },
    prices: async () => null,
  };
  const world = () => {
    const w = reportWorld();
    for (let d = 0; d < 4; d++) {
      w.fill(DEC10 + d * DAY_S, 96, () => ({
        ...{ grid: 336, roof: 0, sock: 36, cells: 0, soc: 50 },
      }));
    }
    return w.s;
  };
  const versions = (s: ReturnType<typeof world>) =>
    reportDays(s.readContextFor(['report:day'], 0, 4e9)).map(d => d.v);

  it('the report keeps its old rows until each is done again', async () => {
    const s = world();
    while ((await fillReportDay(s, FROM, fill)) === 1);
    const range = { from: '2026-12-10', to: '2026-12-13' };
    // As 0.6.8 left it.
    const rows = s.readContextFor(['report:day'], 0, 4e9).map(r => ({
      ...r,
      value: JSON.stringify({ ...JSON.parse(r.value!), v: 1 }),
    }));
    s.writeContext(rows);
    s.setMeta(REPORT_META, JSON.stringify({ v: 1, ...range }));
    expect(reportRange(s)).toEqual(range);
    expect(versions(s)).toEqual([1, 1, 1, 1]);
    const V = REPORT_VERSION;
    const seen: number[][] = [];
    while ((await fillReportDay(s, FROM, fill)) === 1) {
      seen.push(versions(s));
      expect(reportRange(s)).toEqual(range);
    }
    expect(seen).toEqual([
      [1, 1, 1, V],
      [1, 1, V, V],
      [1, V, V, V],
      [V, V, V, V],
    ]);
    expect(JSON.parse(s.getMeta(REPORT_META)!)).toEqual({ v: V, ...range });
  });

  it('days whose price changed are done again, the others are not', async () => {
    const s = world();
    while ((await fillReportDay(s, FROM, fill)) === 1);
    const before = s.readContextFor(['report:day'], 0, 4e9).length;
    reportAgainFrom(s, '2026-12-12');
    expect(reportRange(s)).toEqual({ from: '2026-12-10', to: '2026-12-13' });
    while ((await fillReportDay(s, FROM, fill)) === 1);
    expect(s.readContextFor(['report:day'], 0, 4e9)).toHaveLength(before + 2);
    reportAgainFrom(s, '2026-12-14'); // not worked out yet
    expect(await fillReportDay(s, FROM, fill)).toBe(0);
  });

  it('done again with the same prices: what a day cost stays (0.7.2)', async () => {
    const s = world();
    const known: ReportFill = {
      ...fill,
      prices: async () => ({ at: () => 0.25 }),
    };
    while ((await fillReportDay(s, FROM, known)) === 1);
    const euros = () =>
      reportDays(s.readContextFor(['report:day'], 0, 4e9)).map(d => [
        ...[d.date, d.eur, d.eq, d.ek, d.p?.[0]],
      ]);
    const cost = [[2.016, 0], 96, 8.064, 0.25];
    const DATES = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    expect(euros()).toEqual(DATES.map(d => [d, ...cost]));
    // Nobody knows the prices of those days any more.
    reportAgainFrom(s, '2026-12-12', true);
    while ((await fillReportDay(s, FROM, fill)) === 1);
    expect(euros()).toEqual(DATES.map(d => [d, ...cost]));
    expect(JSON.parse(s.getMeta(REPORT_META)!)).toEqual({
      v: REPORT_VERSION,
      ...{ from: '2026-12-10', to: '2026-12-13' },
    });
    // Other prices: then what it cost is not known, as before.
    reportAgainFrom(s, '2026-12-11', true);
    reportAgainFrom(s, '2026-12-13');
    while ((await fillReportDay(s, FROM, fill)) === 1);
    expect(euros().map(d => d[1])).toEqual([[2.016, 0], null, null, null]);
  });

  it('from the first day on: all of them, the newest first', async () => {
    const s = world();
    while ((await fillReportDay(s, FROM, fill)) === 1);
    for (const date of ['2026-12-10', '2026-12-01']) {
      reportAgainFrom(s, date);
      const range = { from: '2026-12-10', to: '2026-12-13' };
      expect(JSON.parse(s.getMeta(REPORT_META)!)).toEqual({
        v: REPORT_VERSION,
        old: range,
      });
      await fillReportDay(s, FROM, fill);
      expect(JSON.parse(s.getMeta(REPORT_META)!)).toMatchObject({
        from: '2026-12-13',
        to: '2026-12-13',
      });
      while ((await fillReportDay(s, FROM, fill)) === 1);
      expect(reportRange(s)).toEqual(range);
    }
  });

  it('a day measured by a meter that was changed since stays as it was', async () => {
    const s = world();
    while ((await fillReportDay(s, FROM, fill)) === 1);
    const rows = (source: string) =>
      s.readContextFor([source], 0, 4e9).map(r => JSON.parse(r.value!));
    // Another roof meter from the 12th on.
    s.ensureSignal(
      {
        ...{ key: 'roof2/measure_power', deviceId: 'roof2', title: 'roof2' },
        ...{ capability: 'measure_power', deviceName: 'roof2' },
        ...{ units: 'W', kind: 'gauge' as const },
      },
      DEC10 + 2 * DAY_S + 600
    );
    const now: ReportFrom = {
      ...FROM,
      learnKeys: { ...FROM.learnKeys, pvAc: ['roof2/measure_power'] },
    };
    reportAgainFrom(s, '2026-12-10');
    while ((await fillReportDay(s, now, fill)) === 1);
    // Only the days it was there for.
    const dates = rows('report:day').map((d: { date: string }) => d.date);
    expect(dates.filter((d, k) => dates.indexOf(d) !== k).sort()).toEqual([
      '2026-12-12',
      '2026-12-13',
    ]);
    expect(reportRange(s)).toEqual({ from: '2026-12-10', to: '2026-12-13' });
  });

  it('the energy per day too', () => {
    const s = world();
    const old = { v: 1, date: '2026-12-12', quarters: 90, houseKwh: 1 };
    s.writeContext([
      {
        ts: DEC10 + 2 * DAY_S,
        source: 'energy:day',
        key: 'day',
        value: JSON.stringify(old),
      },
    ]);
    s.setMeta(
      'energyDays',
      JSON.stringify({ v: 1, from: old.date, to: old.date })
    );
    const read = () => energyDays(s.readContextFor(['energy:day'], 0, 4e9));
    expect(read()).toEqual([old]);
    expect(fillEnergyDays(s, YEAR, NOW, AMS)).toBe(4);
    expect(read().map(d => [d.v, d.houseKwh])).toEqual(
      Array.from({ length: 4 }, () => [2, 7.2])
    );
  });

  it('but not a day of a meter that was changed since', () => {
    const s = world();
    const old = { v: 1, quarters: 90, houseKwh: 9, sunKwh: 5 };
    const dates = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    s.writeContext(
      dates.map((date, k) => ({
        ts: DEC10 + k * DAY_S,
        source: 'energy:day',
        key: 'day',
        value: JSON.stringify({ ...old, date }),
      }))
    );
    s.setMeta(
      'energyDays',
      JSON.stringify({ v: 1, from: dates[0], to: dates[3] })
    );
    s.ensureSignal(
      {
        ...{ key: 'roof2/measure_power', deviceId: 'roof2', title: 'roof2' },
        ...{ capability: 'measure_power', deviceName: 'roof2' },
        ...{ units: 'W', kind: 'gauge' as const },
      },
      DEC10 + 2 * DAY_S + 600
    );
    const keys = { ...YEAR, pvAc: ['roof2/measure_power'] };
    while (fillEnergyDays(s, keys, NOW, AMS) === 4);
    const read = energyDays(s.readContextFor(['energy:day'], 0, 4e9));
    expect(read.map(d => [d.v, d.houseKwh])).toEqual([
      [1, 9],
      [1, 9],
      [2, 7.2],
      [2, 7.2],
    ]);
  });
});
