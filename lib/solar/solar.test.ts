import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import {
  backtest,
  dailyRaw,
  DEFAULT_FACTOR,
  equalWeights,
  mixValue,
  planeMix,
  train,
  type PlaneDay,
} from './learn';
import { measuredDays } from './measured';
import {
  forecastUrl,
  GTI,
  GTI_DAY1,
  openMeteoAzimuth,
  parseSeries,
  previousRunsUrl,
  roundLocation,
  SOLAR_MODELS,
  type SolarModel,
} from './open-meteo';
import {
  parseLocationInput,
  readOwnLocation,
  SOLAR_LOCATION_KEY,
} from './location';
import { parsePlanes, planesKey, SOLAR_PLANES_KEY } from './planes';
import { energyKwh, hourlyToQuarters, mixedHourlyW } from './quarters';
import { parseWeather, weatherDays, weatherUrl } from './weather';
import {
  darkFrom,
  fetchErrorText,
  LOOKBACK_DAYS,
  SOLAR_META_KEY,
  SolarService,
  type SolarFetch,
} from './service';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const H = 3_600_000;
// 06-12-2026 00:00 local = 05-12 23:00 UTC.
const DAY0_MS = Date.parse('2026-12-05T23:00:00Z');
const DAY0 = DAY0_MS / 1000;

// --- Open-Meteo --------------------------------------------------------------

describe('open-meteo', () => {
  it('turns a compass bearing into Open-Meteo’s azimuth (0 = south)', () => {
    expect(openMeteoAzimuth(93)).toBe(-87); // The owner's roof, east
    expect(openMeteoAzimuth(182)).toBe(2); // carport, south
    expect(openMeteoAzimuth(270)).toBe(90); // west
    expect(openMeteoAzimuth(90)).toBe(-90);
    expect(openMeteoAzimuth(0)).toBe(180); // north
    expect(openMeteoAzimuth(360)).toBe(180);
  });

  it('rounds the location to 2 decimals (± 1 km) before it leaves Homey', () => {
    expect(roundLocation({ lat: 52.123456, lon: 5.187654 })).toEqual({
      lat: 52.12,
      lon: 5.19,
    });
    const url = forecastUrl(
      { lat: 52.123456, lon: 5.187654 },
      { tilt: 45, compass: 93 }
    );
    expect(url).toBe(
      'https://api.open-meteo.com/v1/forecast?latitude=52.12&longitude=5.19' +
        '&hourly=global_tilted_irradiance&tilt=45&azimuth=-87' +
        '&models=best_match,icon_seamless,ecmwf_ifs025,gfs_seamless,meteofrance_seamless' +
        '&forecast_days=3&timezone=GMT&timeformat=unixtime'
    );
    expect(url).not.toContain('52.1234');
  });

  it('asks the previous runs for the day-ahead values of a date range', () => {
    const url = previousRunsUrl(
      { lat: 52.1, lon: 5.2 },
      { tilt: 18, compass: 182 },
      '2026-11-01',
      '2026-12-05'
    );
    expect(url).toContain('previous-runs-api.open-meteo.com');
    expect(url).toContain('hourly=global_tilted_irradiance_previous_day1');
    expect(url).toContain('&tilt=18&azimuth=2');
    expect(url).toContain('&start_date=2026-11-01&end_date=2026-12-05');
  });

  it('reads one series per model, as Open-Meteo answered on 06-12', () => {
    // Shape of the answer seen at De Bilt (values shortened).
    const s = parseSeries(
      {
        latitude: 52.096,
        hourly_units: { time: 'unixtime' },
        hourly: {
          time: [1796515200, 1796518800, 1796522400],
          global_tilted_irradiance_best_match: [0, 4.4, 27.2],
          global_tilted_irradiance_icon_seamless: [0, 29.5, 89],
          global_tilted_irradiance_gfs_seamless: [0, null, -1],
        },
      },
      GTI
    );
    expect(s.t).toEqual([1796515200000, 1796518800000, 1796522400000]);
    expect(s.values.best_match).toEqual([0, 4.4, 27.2]);
    expect(s.values.gfs_seamless).toEqual([0, null, 0]);
    expect(s.values.ecmwf_ifs025).toBeUndefined();
  });

  it('refuses what it cannot use, with a reason', () => {
    expect(() => parseSeries(null, GTI)).toThrow('geen antwoord');
    expect(() =>
      parseSeries({ error: true, reason: 'Parameter x is invalid' }, GTI)
    ).toThrow('Open-Meteo: Parameter x is invalid');
    expect(() => parseSeries({ hourly: {} }, GTI)).toThrow('geen uurreeks');
    expect(() => parseSeries({ hourly: { time: [1] } }, GTI_DAY1)).toThrow(
      'geen global_tilted_irradiance_previous_day1 per model'
    );
  });
});

// --- planes ------------------------------------------------------------------

describe('parsePlanes', () => {
  it("reads the owner's two planes, as text or as a list", () => {
    const list = [
      {
        name: 'Dak',
        kwp: 2.22,
        tilt: 45,
        compass: 93,
        kind: 'ac',
        measured: { deviceId: 'pv', capability: 'measure_power' },
      },
      {
        name: 'Carport',
        kwp: '1.33',
        tilt: 18,
        compass: 182,
        kind: 'dc',
        measured: { deviceId: 'pvdc', capability: 'measure_power' },
      },
    ];
    const a = parsePlanes(list);
    expect(a.notes).toEqual([]);
    expect(a.planes[1]).toEqual({
      name: 'Carport',
      kwp: 1.33,
      tilt: 18,
      compass: 182,
      kind: 'dc',
      measured: { deviceId: 'pvdc', capability: 'measure_power' },
    });
    expect(parsePlanes(JSON.stringify(list)).planes).toEqual(a.planes);
    expect(planesKey(a.planes)).toBe(planesKey(parsePlanes(list).planes));
  });

  it('skips a plane without numbers, and says why', () => {
    const r = parsePlanes([
      { name: 'Schuur', kwp: '', tilt: 95, compass: 10 },
      { kwp: 1, tilt: 30, compass: 360, measured: { deviceId: '' } },
    ]);
    expect(r.notes).toEqual(['Schuur: kWp, helling ontbreekt of klopt niet']);
    expect(r.planes).toEqual([
      {
        name: 'Dakvlak 2',
        kwp: 1,
        tilt: 30,
        compass: 0,
        kind: 'ac',
        measured: null,
      },
    ]);
    expect(parsePlanes('{').notes).toEqual([
      'dakvlakken: instelling onleesbaar',
    ]);
    expect(parsePlanes(undefined)).toEqual({ planes: [], notes: [] });
  });

  it('keeps at most four planes', () => {
    const p = { kwp: 1, tilt: 30, compass: 180 };
    const r = parsePlanes([p, p, p, p, p]);
    expect(r.planes).toHaveLength(4);
    expect(r.notes).toEqual(['Dakvlak 5: meer dan 4 dakvlakken']);
  });
});

// --- measured ----------------------------------------------------------------

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind: 'gauge',
  };
}

function agg(signalId: number, ts: number, mean: number): Aggregate {
  return {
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
  };
}

/** A day of quarters: `w(slot)` W per local quarter. */
function quarters(
  s: SqliteStorage,
  id: number,
  dayStart: number,
  w: (slot: number) => number,
  count = 96
): void {
  s.writeAggregates(
    'quarter',
    Array.from({ length: count }, (_, slot) =>
      agg(id, dayStart + slot * 900, w(slot))
    )
  );
}

describe('measuredDays', () => {
  const opts = { timeZone: AMS, maxW: 2886 };

  it('adds up the quarters of a day, the night ignored', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(signal('pv/measure_power'), DAY0);
    // 400 W from 10:00 to 12:00, 39 W of a hanging meter at night.
    quarters(s, id, DAY0, slot =>
      slot >= 40 && slot < 48 ? 400 : slot < 20 ? 39 : 0
    );
    const dark = (a: number): boolean => a < DAY0 + 8 * 3600;
    const r = measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 86400, {
      ...opts,
      dark,
    });
    expect(r.days.get('2026-12-06')).toEqual({
      date: '2026-12-06',
      kwh: 0.8,
      source: 'quarters',
    });
    const raw = measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 86400, opts);
    expect(raw.days.get('2026-12-06')!.kwh).toBeCloseTo(
      0.8 + 20 * 39 * 0.00025
    );
  });

  it('0.4.4: with the meter, a reading that hangs in daylight counts 0 too', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(signal('pv/measure_power'), DAY0);
    const meter = s.ensureSignal(signal('pv/meter_power'), DAY0);
    // 283 W hanging 10:00–16:00 (21-10, the Zonneplan cloud offline),
    // the meter (0.01 kWh steps) standing still at 7998.38 kWh.
    quarters(s, id, DAY0, slot => (slot >= 40 && slot < 64 ? 283 : 0));
    s.writeAggregates(
      'quarter',
      Array.from({ length: 96 }, (_, slot) => ({
        ...agg(meter, DAY0 + slot * 900, 7998.38),
        delta: 0,
        rise: 0,
      }))
    );
    const r = measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 86400, {
      ...opts,
      meterKey: 'pv/meter_power',
    });
    // The first three quarters of it cannot be told apart yet.
    expect(r.days.get('2026-12-06')!.kwh).toBeCloseTo(3 * 283 * 0.00025, 3);
  });

  it('leaves out a day that is not 90 % measured, or has a spike', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(signal('pv/measure_power'), DAY0);
    quarters(s, id, DAY0, () => 100, 80);
    quarters(s, id, DAY0 + 86400, slot => (slot === 50 ? 25000 : 100));
    const r = measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 2 * 86400, opts);
    expect([...r.days.keys()]).toEqual([]);
    expect(r.faulty).toEqual(['2026-12-07']);
    expect(
      measuredDays(s, 'other/measure_power', DAY0, DAY0 + 86400, opts).days.size
    ).toBe(0);
  });

  it('uses Insights per hour, else per 6 hours, before the app recorded', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(signal('pv/measure_power'), DAY0);
    const d1 = DAY0 - 86400; // 05-12: hourly
    const d2 = DAY0 - 2 * 86400; // 04-12: 6-hourly, and too few hours
    s.writeInsights([
      ...Array.from({ length: 24 }, (_, h) => ({
        signalId: id,
        ts: d1 + h * 3600,
        res: 3600,
        value: h === 11 || h === 12 ? 200 : 0,
      })),
      ...Array.from({ length: 4 }, (_, k) => ({
        signalId: id,
        ts: d2 + k * 6 * 3600,
        res: 21600,
        value: 100,
      })),
      ...Array.from({ length: 10 }, (_, h) => ({
        signalId: id,
        ts: d2 + h * 3600,
        res: 3600,
        value: 999,
      })),
    ]);
    const r = measuredDays(s, 'pv/measure_power', d2, DAY0, opts);
    expect(r.days.get('2026-12-05')).toEqual({
      date: '2026-12-05',
      kwh: 0.4,
      source: 'insights',
    });
    expect(r.days.get('2026-12-04')!.kwh).toBe(2.4);
  });
});

// --- learning ----------------------------------------------------------------

/** Plane days: measured m(j); raw per model = measured ÷ factor × noise. */
function planeDays(
  n: number,
  meas: (j: number) => number | null,
  raw: Partial<Record<SolarModel, (j: number, m: number) => number | null>>
): PlaneDay[] {
  return Array.from({ length: n }, (_, j) => {
    const m = meas(j);
    const base = m ?? 1;
    const r: PlaneDay['raw'] = {};
    for (const [model, f] of Object.entries(raw) as Array<
      [SolarModel, (j: number, m: number) => number | null]
    >) {
      r[model] = f(j, base);
    }
    return {
      date: `2026-11-${String(j + 1).padStart(2, '0')}`,
      meas: m,
      raw: r,
    };
  });
}

describe('dailyRaw', () => {
  it('adds the hours of a local day × kWp ÷ 1000, per model', () => {
    const t = Array.from({ length: 26 }, (_, i) => DAY0_MS + i * H);
    const s = {
      t,
      values: {
        icon_seamless: t.map((_, i) => (i === 12 ? 300 : 100)),
        gfs_seamless: t.map((_, i) => (i === 5 ? null : 100)),
      },
    };
    const r = dailyRaw(s, 2, DAY0_MS, DAY0_MS + 24 * H);
    // Hours ending at 01:00 … 24:00: 24 values, one of them 300.
    expect(r.icon_seamless).toBeCloseTo(((23 * 100 + 300) * 2) / 1000);
    expect(r.gfs_seamless).toBeNull();
    const short = dailyRaw(
      {
        t: t.slice(0, 10),
        values: { icon_seamless: t.slice(0, 10).map(() => 1) },
      },
      2,
      DAY0_MS,
      DAY0_MS + 24 * H
    );
    expect(short.icon_seamless).toBeNull();
  });
});

describe('train and backtest', () => {
  const exact = (f: number) => (_j: number, m: number) => m / f;

  it('learns measured ÷ forecast per model, equal weights when both are right', () => {
    const p = planeDays(10, j => 2 + (j % 3), {
      icon_seamless: exact(0.7),
      gfs_seamless: exact(0.5),
    });
    const t = train([p], 10)!;
    expect(t.days).toBe(10);
    expect(t.factors[0]!.icon_seamless).toBeCloseTo(0.7, 12);
    expect(t.factors[0]!.gfs_seamless).toBeCloseTo(0.5, 12);
    expect(t.weights.icon_seamless).toBeCloseTo(0.5, 12);
    expect(t.mae.gfs_seamless).toBeCloseTo(0, 12);
    expect(train([p], 4)).toBeNull(); // fewer than 5 days
  });

  it('gives a model that misses more a smaller weight', () => {
    const noisy = (j: number, m: number): number =>
      (m / 0.5) * (j % 2 ? 0.8 : 1.2);
    const p = planeDays(14, j => 2 + (j % 3), {
      icon_seamless: exact(0.7),
      gfs_seamless: noisy,
    });
    const t = train([p], 14)!;
    // Independent: factor = Σ measured ÷ Σ raw, error after that factor.
    let sm = 0;
    let sr = 0;
    for (let j = 0; j < 14; j++) {
      sm += 2 + (j % 3);
      sr += noisy(j, 2 + (j % 3));
    }
    const f = sm / sr;
    let err = 0;
    for (let j = 0; j < 14; j++)
      err += Math.abs(f * noisy(j, 2 + (j % 3)) - (2 + (j % 3)));
    const mae = err / 14;
    expect(t.factors[0]!.gfs_seamless).toBeCloseTo(f, 12);
    expect(t.mae.gfs_seamless).toBeCloseTo(mae, 12);
    const wIcon = 1 / 0.05;
    const wGfs = 1 / mae;
    expect(t.weights.icon_seamless).toBeCloseTo(wIcon / (wIcon + wGfs), 12);
    expect(equalWeights(t).weights.gfs_seamless).toBe(0.5);
  });

  it('looks back walk-forward: each day only with the days before it', () => {
    const p = planeDays(10, j => (j === 7 ? null : 2 + (j % 3)), {
      icon_seamless: exact(0.7),
      gfs_seamless: exact(0.5),
    });
    const r = backtest([p]);
    // Days 0–4 learn; 5, 6, 8, 9 are predicted (7 was not measured).
    expect(r.list.map(d => d.date)).toEqual([
      '2026-11-06',
      '2026-11-07',
      '2026-11-09',
      '2026-11-10',
    ]);
    expect(r.summary!.days).toBe(4);
    expect(r.summary!.biasPct).toBe(0);
    expect(r.summary!.mae).toBe(0);
    expect(r.list[0]!.byModel.gfs_seamless).toBe(r.list[0]!.meas);
    expect(r.trained!.days).toBe(9);
  });

  it('counts a bias in the total, and keeps a plane without a meter at 0.8', () => {
    // The sun turns: the last days give 20 % more than the forecast says.
    const a = planeDays(12, () => 2, {
      icon_seamless: (j, m) => (j < 10 ? m / 0.7 : m / 0.7 / 1.2),
    });
    const b = planeDays(12, () => null, { icon_seamless: () => 1 });
    const r = backtest([a, b]);
    expect(r.list).toHaveLength(7);
    expect(r.list[6]!.planes[1]).toEqual({ meas: null, pred: null });
    // Day 10 and 11: predicted 2 ÷ 1.2 against 2 measured; the factor of day
    // 11 has learned a little from day 10.
    expect(r.list[5]!.pred).toBeCloseTo(2 / 1.2, 3);
    expect(r.summary!.biasPct).toBeLessThan(0);
    expect(r.trained!.factors[1]!.icon_seamless).toBe(DEFAULT_FACTOR);
    expect(
      mixValue({ icon_seamless: 1 }, planeMix(r.trained, 1, ['icon_seamless']))
    ).toBe(DEFAULT_FACTOR);
  });

  it('0.4.27: a battery full by day does not take the days of the roof away', () => {
    const roof = planeDays(25, j => 2 + (j % 3), { icon_seamless: exact(0.7) });
    const onBattery = (free: number) =>
      planeDays(25, j => (j >= 10 && j < 10 + free ? 1 : null), {
        icon_seamless: () => 1 / 0.7,
      });
    // 0 to 4 days that count: the roof as if there were none.
    for (const free of [0, 1, 3, 4]) {
      const r = backtest([roof, onBattery(free)]);
      expect(r.trained!.factors[0]!.icon_seamless).toBeCloseTo(0.7, 9);
      expect(r.trained!.factors[1]!.icon_seamless).toBe(DEFAULT_FACTOR);
      expect(r.trained!.days).toBe(14);
      expect(r.list).toHaveLength(20);
    }
    const all = backtest([roof, onBattery(15)]);
    expect(all.trained!.factors[1]!.icon_seamless).toBeCloseTo(0.7, 9);
  });

  it('without learning: the rule of thumb and equal weights', () => {
    const mix = planeMix(null, 0, ['icon_seamless', 'gfs_seamless']);
    expect(mix).toEqual([
      { m: 'icon_seamless', f: 0.8, w: 0.5 },
      { m: 'gfs_seamless', f: 0.8, w: 0.5 },
    ]);
    expect(mixValue({ icon_seamless: 100, gfs_seamless: null }, mix)).toBe(80);
    expect(mixValue({}, mix)).toBeNull();
  });
});

// --- quarters ----------------------------------------------------------------

describe('quarters', () => {
  const T10 = Date.parse('2026-12-06T10:00:00Z');
  const t = [T10, T10 + H];

  it('interpolates between the middles of the hours', () => {
    const q = hourlyToQuarters(t, [100, 300], T10 - H - 900_000, 10);
    // 08:45 outside, 09:00 and 09:15 first half of the first hour, then
    // from its middle (09:30) towards the next (10:30), last half, after.
    expect(q).toEqual([0, 100, 100, 125, 175, 225, 275, 300, 300, 0]);
  });

  it('mixes the models per hour × kWp, and sums energy per day', () => {
    const series = {
      t,
      values: { icon_seamless: [100, 200], gfs_seamless: [300, null] },
    };
    const w = mixedHourlyW(series, 2, [
      { m: 'icon_seamless', f: 0.5, w: 0.5 },
      { m: 'gfs_seamless', f: 0.5, w: 0.5 },
    ]);
    expect(w).toEqual([200, 200]); // (50 + 150) ÷ 1 × 2; 100 × 2
    expect(energyKwh(t, w, T10 - H, T10 + H)).toBeCloseTo(0.4);
    expect(energyKwh(t, w, T10 + 2 * H, T10 + 3 * H)).toBeNull();
  });

  it('is dark only where no model saw sun', () => {
    const dark = darkFrom({ t, values: { icon_seamless: [0, 5] } });
    expect(dark(T10 / 1000 - 3600, T10 / 1000)).toBe(true);
    expect(dark(T10 / 1000, T10 / 1000 + 900)).toBe(false);
    expect(dark(T10 / 1000 + 7200, T10 / 1000 + 9000)).toBe(false); // unknown
  });
});

// --- the service -------------------------------------------------------------

describe('SolarService', () => {
  // Sunday 06-12-2026 13:00 local.
  const NOW = Date.parse('2026-12-06T12:00:00Z');
  const LOC = { lat: 52.123456, lon: 5.187654 };
  const PLANE = {
    name: 'Dak',
    kwp: 2,
    tilt: 45,
    compass: 93,
    kind: 'ac',
    measured: { deviceId: 'pv', capability: 'measure_power' },
  };

  /** 5 °C rising 0.1 per hour, overcast (WMO 3), rain at 15:00 UTC. */
  function weatherAnswer(startMs: number, hours: number): unknown {
    const time = Array.from(
      { length: hours },
      (_, i) => startMs / 1000 + i * 3600
    );
    return {
      hourly: {
        time,
        temperature_2m: time.map((_, i) => Math.round((5 + i / 10) * 10) / 10),
        cloud_cover: time.map(() => 100),
        weather_code: time.map(x =>
          new Date(x * 1000).getUTCHours() === 15 ? 61 : 3
        ),
        precipitation: time.map(x =>
          new Date(x * 1000).getUTCHours() === 15 ? 0.4 : 0
        ),
      },
    };
  }

  /** Sun 10:00–15:00 UTC: 100 W/m², GFS twice as much. */
  function answer(variable: string, startMs: number, hours: number): unknown {
    const time = Array.from(
      { length: hours },
      (_, i) => startMs / 1000 + i * 3600
    );
    const hourly: Record<string, unknown> = { time };
    for (const m of SOLAR_MODELS) {
      hourly[`${variable}_${m}`] = time.map(x => {
        const h = new Date(x * 1000).getUTCHours();
        const sun = h >= 11 && h <= 15 ? 100 : 0;
        return m === 'gfs_seamless' ? 2 * sun : sun;
      });
    }
    return { latitude: 52.12, hourly };
  }

  function setup(opts: { measuredDays?: number; fail?: string } = {}) {
    const storage = new SqliteStorage(sqlite, null);
    const id = storage.ensureSignal(signal('pv/measure_power'), DAY0);
    // The last days measured: 140 W during the 5 sunny hours = 0.7 kWh.
    for (let k = 1; k <= (opts.measuredDays ?? 8); k++) {
      const day = DAY0 - k * 86400;
      quarters(storage, id, day, slot => (slot >= 44 && slot < 64 ? 140 : 0));
    }
    const urls: string[] = [];
    const fetch: SolarFetch = async url => {
      urls.push(url);
      if (opts.fail) throw new Error(opts.fail);
      const q = new URL(url).searchParams;
      const body = url.includes('temperature_2m')
        ? weatherAnswer(Date.parse('2026-12-06T00:00:00Z'), 72)
        : url.includes('previous-runs')
          ? answer(
              GTI_DAY1,
              Date.parse(`${q.get('start_date')}T00:00:00Z`),
              (Date.parse(`${q.get('end_date')}T00:00:00Z`) -
                Date.parse(`${q.get('start_date')}T00:00:00Z`)) /
                H +
                24
            )
          : answer(GTI, Date.parse('2026-12-06T00:00:00Z'), 72);
      return { ok: true, status: 200, json: async () => body };
    };
    const settings = new Map<string, unknown>([[SOLAR_PLANES_KEY, [PLANE]]]);
    const errors: unknown[][] = [];
    let clock = NOW;
    const service = new SolarService({
      settings: () => ({ get: (k: string) => settings.get(k) }),
      storage: () => storage,
      location: () => LOC,
      fetch,
      timeZone: () => AMS,
      now: () => clock,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: (...a: unknown[]) => errors.push(a),
    });
    return {
      service,
      storage,
      urls,
      settings,
      errors,
      setNow: (ms: number) => (clock = ms),
    };
  }

  it('looks back, learns the factor, and plans with it', async () => {
    const { service, storage, urls, setNow } = setup();
    await service.runOnce();
    const st = service.status();
    expect(st.lastError).toBeNull();
    // Weather, the look back, the forecast of the plane.
    expect(urls).toHaveLength(3);
    expect(urls[0]).toContain('hourly=temperature_2m,cloud_cover');
    expect(urls[1]).toContain('previous-runs');
    expect(urls.every(u => u.includes('latitude=52.12&longitude=5.19'))).toBe(
      true
    );
    // 0.3.2: the location used, rounded, only in the status for the page.
    expect(st.location).toEqual({ source: 'homey', lat: 52.12, lon: 5.19 });
    expect(st.weather!.days[0]).toEqual({
      date: '2026-12-06',
      tMin: 5,
      tMax: 7.2,
      cloud: 100,
      rain: 0.4,
      code: 3,
    });
    expect(st.weather!.hours[0]!.t).toBe(NOW);
    // 0.4.27: the same hours per quarter, for the battery in the cold.
    const [first, , , , next] = service.outdoor(NOW, 5)!;
    expect(next! - first!).toBeCloseTo(0.1, 6);
    const bt = st.backtest!;
    expect(bt.from).toBe('2026-11-01');
    expect(bt.to).toBe('2026-12-05');
    expect(bt.list).toHaveLength(3); // 8 measured days, 5 to learn from
    expect(bt.unmeasured).toBe(LOOKBACK_DAYS - 8);
    expect(bt.summary!.mae).toBe(0);
    expect(bt.trained!.factors[0]!.icon_seamless).toBeCloseTo(0.7, 9);
    expect(bt.trained!.factors[0]!.gfs_seamless).toBeCloseTo(0.35, 9);
    expect(st.weights!.icon_seamless).toBeCloseTo(0.2, 9);
    expect(st.planes[0]!.todayKwh).toBe(0.7);
    expect(st.planes[0]!.tomorrowKwh).toBe(0.7);
    expect(storage.getMeta(SOLAR_META_KEY)).toContain('"key"');

    const q = service.quarters(NOW, 16)!;
    expect(q.dc).toEqual(Array(16).fill(0));
    // 12:00 UTC lies between the middles of two sunny hours: 140 W.
    expect(q.ac[0]).toBeCloseTo(140, 9);
    // 15:00–15:15 UTC: towards the dark hour after the sun; 15:30: dark.
    expect(q.ac[12]).toBeCloseTo(140 * 0.375, 9);
    expect(q.ac[14]).toBe(0);
    expect(q.route).toBe(
      'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 8 dagen)'
    );

    // The next run looks back only after 20 hours, or when a plane changes.
    await service.runOnce();
    expect(urls).toHaveLength(5);
    // 0.4.8: and each night from 00:30, so yesterday is in.
    setNow(Date.parse('2026-12-06T23:15:00Z')); // 00:15 local: not yet
    await service.runOnce();
    expect(urls).toHaveLength(7);
    setNow(Date.parse('2026-12-06T23:45:00Z')); // 00:45 local
    await service.runOnce();
    expect(urls).toHaveLength(10);
    expect(service.status().backtest!.to).toBe('2026-12-06');
  });

  it('keeps a forecast for 24 hours when Open-Meteo cannot be reached, and says how old', async () => {
    const { service, setNow } = setup();
    await service.runOnce();
    setNow(NOW + 2 * H);
    expect(service.quarters(NOW + 2 * H, 4)!.route).toBe(
      'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 8 dagen; verwachting van 13:00)'
    );
    expect(service.quarters(NOW + 25 * H, 4)).toBeNull();
  });

  it('uses the location the user filled in, and looks back again for it', async () => {
    const { service, settings, urls } = setup();
    await service.runOnce();
    settings.set(SOLAR_LOCATION_KEY, { lat: 51.4412, lon: 5.4778 });
    await service.runOnce();
    expect(service.status().location).toEqual({
      source: 'own',
      lat: 51.44,
      lon: 5.48,
    });
    // weather + look back + forecast again, now at the other place.
    expect(urls.slice(3)).toHaveLength(3);
    expect(
      urls.slice(3).every(u => u.includes('latitude=51.44&longitude=5.48'))
    ).toBe(true);
  });

  it('starts with the rule of thumb when there is too little to learn', async () => {
    const { service } = setup({ measuredDays: 3 });
    await service.runOnce();
    expect(service.status().backtest!.summary).toBeNull();
    expect(service.quarters(NOW, 1)!.route).toContain(
      'nog niet geleerd: factor 0,8'
    );
    // Without learning: 0.8 × (4 × 100 + 200) ÷ 5 × 2 kWp
    expect(service.quarters(NOW, 1)!.ac[0]).toBeCloseTo(0.8 * 120 * 2, 9);
  });

  it('never puts the location in an error, a note or the log', async () => {
    const { service, errors } = setup({
      fail: 'connect ECONNREFUSED to latitude=52.12&longitude=5.19',
    });
    await service.runOnce();
    const st = service.status();
    expect(st.lastError).toContain('***');
    expect(st.lastError).not.toContain('52.12');
    expect(st.notes.join(' ')).not.toMatch(/52\.12|5\.19/);
    expect(JSON.stringify(errors)).not.toMatch(/52\.12|5\.19/);
    expect(service.quarters(NOW, 4)).toBeNull();
  });

  it('says so without planes or without a location', async () => {
    const a = setup();
    a.settings.delete(SOLAR_PLANES_KEY);
    await a.service.runOnce();
    expect(a.service.status().notes).toEqual([
      'geen dakvlakken ingevuld (Instellen, Meters en zon)',
    ]);
    // Only the weather, which needs no planes.
    expect(a.urls).toHaveLength(1);
    expect(a.service.status().weather!.days).toHaveLength(3);
    const storage = new SqliteStorage(sqlite, null);
    const b = new SolarService({
      settings: () => ({ get: () => [PLANE] }),
      storage: () => storage,
      location: () => null,
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      timeZone: () => AMS,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    await b.runOnce();
    expect(b.status().lastError).toBe('Homey geeft geen locatie');
  });

  it('names a timeout and the network code of a failed fetch', () => {
    expect(fetchErrorText(new Error('aborted'), true)).toBe(
      'Open-Meteo: geen antwoord binnen 20 s'
    );
    const e = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ENOTFOUND' },
    });
    expect(fetchErrorText(e, false)).toBe('fetch failed (ENOTFOUND)');
    expect(fetchErrorText('boom', false)).toBe('boom');
  });

  it('names Open-Meteo’s reason on an HTTP error', async () => {
    const storage = new SqliteStorage(sqlite, null);
    let asked = 0;
    const s = new SolarService({
      settings: () => ({ get: () => [PLANE] }),
      storage: () => storage,
      location: () => LOC,
      fetch: async () => {
        asked++;
        return {
          ok: false,
          status: 429,
          json: async () => ({
            error: true,
            reason: 'Daily API request limit exceeded',
          }),
        };
      },
      timeZone: () => AMS,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    await s.runOnce();
    expect(s.status().lastError).toBe(
      'Open-Meteo HTTP 429: Daily API request limit exceeded'
    );
    // 0.5.1: the error once, not again as a note; the 429 of the
    // weather holds the rest of the run (one request, no hammering), and
    // each part says it and when the app asks again (≥ 5 minutes).
    expect(s.status().notes).toEqual([]);
    expect(asked).toBe(1);
    const f = s.status().fetch!;
    expect(f.weather.failure).toMatchObject({ kind: 'limit', status: 429 });
    expect(f.forecast.failure).toMatchObject({ kind: 'limit', status: 429 });
    expect(f.weather.retryAt).toBe(NOW + 5 * 60_000);
    expect(f.forecast.retryAt).toBe(NOW + 5 * 60_000);
  });
});

// --- location and weather (0.3.2) --------------------------------------------

describe('parseLocationInput', () => {
  const at = { lat: 51.4412, lon: 5.4778 };
  it('reads coordinates as people paste them', () => {
    expect(parseLocationInput('51.4412, 5.4778')).toEqual(at);
    expect(parseLocationInput(' 51.4412 5.4778 ')).toEqual(at);
    expect(parseLocationInput('51.4412;5.4778')).toEqual(at);
    expect(parseLocationInput('51,4412 5,4778')).toEqual(at);
    expect(parseLocationInput('-33.86, 151.21')).toEqual({
      lat: -33.86,
      lon: 151.21,
    });
  });

  it('reads a Google Maps link: the pin first, then the middle of the map', () => {
    expect(
      parseLocationInput(
        'https://www.google.com/maps/place/X/@51.44,5.47,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d51.4412!4d5.4778'
      )
    ).toEqual(at);
    expect(
      parseLocationInput('https://www.google.com/maps/@51.4412,5.4778,15z')
    ).toEqual(at);
    expect(
      parseLocationInput('https://maps.google.com/?q=51.4412,5.4778')
    ).toEqual(at);
    expect(
      parseLocationInput(
        'https://www.google.com/maps/search/?api=1&query=51.4412%2C5.4778'
      )
    ).toEqual(at);
  });

  it('refuses what is not a place', () => {
    expect(parseLocationInput('')).toBeNull();
    expect(parseLocationInput('Markt 1, Eindhoven')).toBeNull();
    expect(parseLocationInput('95, 5')).toBeNull();
    expect(parseLocationInput('0, 0')).toBeNull();
  });

  it('reads the stored own location, or none', () => {
    expect(readOwnLocation(at)).toEqual(at);
    expect(readOwnLocation(null)).toBeNull();
    expect(readOwnLocation({ lat: '51', lon: 5 })).toBeNull();
  });
});

describe('weather', () => {
  it('asks Open-Meteo for temperature, clouds, weather and rain, rounded', () => {
    expect(weatherUrl({ lat: 52.123456, lon: 5.187654 })).toBe(
      'https://api.open-meteo.com/v1/forecast?latitude=52.12&longitude=5.19' +
        '&hourly=temperature_2m,cloud_cover,weather_code,precipitation' +
        '&forecast_days=3&timezone=GMT&timeformat=unixtime'
    );
  });

  it('reads the hours as Open-Meteo answered at De Bilt on 06-12', () => {
    const h = parseWeather({
      hourly_units: { temperature_2m: '°C', weather_code: 'wmo code' },
      hourly: {
        time: [1796515200, 1796518800],
        temperature_2m: [5.0, 5.2],
        cloud_cover: [100, 99],
        weather_code: [3, 51],
        precipitation: [0, 0.1],
      },
    });
    expect(h).toEqual([
      { t: 1796515200000, temp: 5, cloud: 100, code: 3, rain: 0 },
      { t: 1796518800000, temp: 5.2, cloud: 99, code: 51, rain: 0.1 },
    ]);
    expect(() => parseWeather({ hourly: {} })).toThrow('geen uurreeks');
    expect(() => parseWeather({ error: true, reason: 'x' })).toThrow(
      'Open-Meteo: x'
    );
  });

  it('sums up a local day: low, high, clouds by day, rain, most common weather', () => {
    const start = DAY0_MS - 2 * H; // two hours of the day before
    const hours = Array.from({ length: 26 }, (_, i) => {
      const local = i - 2; // local hour of 06-12
      return {
        t: start + i * H,
        temp: local,
        cloud: local >= 8 && local <= 18 ? 50 : 100,
        code: local >= 8 && local <= 12 ? 61 : 2,
        rain: local === 10 ? 1.25 : 0,
      };
    });
    const days = weatherDays(hours, AMS);
    // The two hours of 05-12 are too few to make a day.
    expect(days).toEqual([
      { date: '2026-12-06', tMin: 0, tMax: 23, cloud: 50, rain: 1.3, code: 2 },
    ]);
  });
});
