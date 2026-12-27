import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import {
  euroAdvice,
  quantile,
  REPLAY_PCTS,
  solarShare,
  type ReplayDay,
} from './advice';
import { curtailedQuarters, hoursOf } from './curtailed';
import { dailyRaw } from './learn';
import { measuredDays, measuredQuartersW } from './measured';
import {
  nowcastDay,
  nowcastVerdict,
  nowFactor,
  nowRatio,
  parseLiveRow,
} from './nowcast';
import { GTI, GTI_DAY1, SOLAR_MODELS } from './open-meteo';
import { SOLAR_PLANES_KEY } from './planes';
import {
  cellOf,
  positionBacktest,
  positionFactor,
  trainPosition,
  type HourCell,
} from './position';
import {
  BACKTEST_VERSION,
  SOLAR_META_KEY,
  SolarService,
  type SolarDeps,
} from './service';
import { sunElevation, sunPosition } from './sun';
import { verdict } from './verdict';

/** 0.4.27: the corrections and the advice. */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const DAY0 = Date.parse('2026-12-05T23:00:00Z') / 1000; // Sun 06-12 00:00
const LOC = { lat: 52.1, lon: 5.2 };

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

/** A quarter that moves a little, as real sun does. */
function agg(signalId: number, ts: number, mean: number, flat = false) {
  const a: Aggregate = {
    signalId,
    ts,
    n: 15,
    mean,
    min: flat || mean === 0 ? mean : mean - 5,
    max: flat || mean === 0 ? mean : mean + 5,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
  };
  return a;
}

describe('sunPosition', () => {
  it('has the height of sunElevation, and stands in the south at noon', () => {
    const noon = Date.parse('2026-12-15T11:35:00Z') / 1000; // 5.2° east
    const p = sunPosition(LOC.lat, LOC.lon, noon);
    expect(p.el).toBe(sunElevation(LOC.lat, LOC.lon, noon));
    expect(p.az).toBeGreaterThan(178);
    expect(p.az).toBeLessThan(182);
    expect(sunPosition(LOC.lat, LOC.lon, noon - 3 * 3600).az).toBeLessThan(150);
    expect(sunPosition(LOC.lat, LOC.lon, noon + 3 * 3600).az).toBeGreaterThan(
      210
    );
  });
});

describe('verdict: only used when better', () => {
  const pairs = (n: number, after: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => ({ before: 0.5, after: after(i) }));

  it('needs ten days, 5 % less error and more than half of the days', () => {
    expect(
      verdict(
        pairs(9, () => 0.1),
        false
      ).why
    ).toBe('few');
    expect(
      verdict(
        pairs(10, () => 0.4),
        false
      )
    ).toEqual({
      used: true,
      days: 10,
      need: 10,
      before: 0.5,
      after: 0.4,
      wins: 10,
      why: 'better',
    });
    expect(
      verdict(
        pairs(10, () => 0.49),
        false
      ).why
    ).toBe('same');
    expect(
      verdict(
        pairs(10, () => 0.6),
        false
      ).why
    ).toBe('worse');
    // One lucky day does not count as better.
    const lucky = verdict(
      pairs(10, i => (i === 0 ? 0 : 0.501)),
      false
    );
    expect(lucky).toMatchObject({ used: false, wins: 1, why: 'same' });
  });

  it('stays on while it is not worse, and never harms the day total', () => {
    expect(
      verdict(
        pairs(10, () => 0.49),
        true
      ).used
    ).toBe(true);
    expect(
      verdict(
        pairs(10, () => 0.51),
        true
      ).used
    ).toBe(false);
    const total = { before: 1, after: 1.04 };
    expect(
      verdict(
        pairs(10, () => 0.2),
        true,
        undefined,
        total
      ).why
    ).toBe('total');
  });
});

// --- per position of the sun -------------------------------------------

/** A December day of a plane that gets nothing before 10:00 local. */
function shadedDay(scale = 1): HourCell[] {
  const start = DAY0;
  return [8, 9, 10, 11, 12, 13, 14, 15].map(h => {
    const at = sunPosition(LOC.lat, LOC.lon, start + h * 3600 + 1800);
    const predWh = 100 * scale;
    return { ...at, predWh, measWh: h < 10 ? 0 : (800 / 6) * scale };
  });
}

describe('correction per position of the sun', () => {
  it('learns the shade of the morning and keeps the total of the day', () => {
    const days = Array.from({ length: 14 }, () => shadedDay());
    const m = trainPosition(days, 14, 2)!;
    expect(m.days).toBe(14);
    const f = shadedDay().map(x => positionFactor(m, x.az, x.el));
    expect(f[0]).toBeLessThan(0.2);
    expect(f[1]).toBeLessThan(0.2);
    expect(f[4]).toBeGreaterThan(1.2);
    expect(f.reduce((s, x) => s + x, 0)).toBeCloseTo(8, 2);
  });

  it('does nothing with fewer than five days or at an unseen position', () => {
    const days = [shadedDay(), null, shadedDay(), shadedDay(), shadedDay()];
    expect(trainPosition(days, 5, 2)).toBeNull();
    expect(positionFactor(null, 180, 15)).toBe(1);
    const m = trainPosition([...days, shadedDay()], 6, 2)!;
    expect(positionFactor(m, 300, 5)).toBe(1);
    // Same direction, higher sun: what its column learned.
    const x = shadedDay()[1]!;
    expect(positionFactor(m, x.az, 40)).toBe(m.cols[cellOf(x.az, 0).col]);
  });

  it('judges each day with the days before it only', () => {
    // The shade starts on day 15: that day cannot know it yet.
    const plain = shadedDay().map(x => ({ ...x, measWh: x.predWh }));
    const days = Array.from({ length: 16 }, (_, j) =>
      j < 15 ? plain : shadedDay()
    );
    const r = positionBacktest([{ kwp: 2, days }], false);
    expect(r.verdict.days).toBe(11); // days 5–15
    expect(r.verdict.before).toBe(r.verdict.after);
    expect(r.verdict.used).toBe(false);
    const shaded = positionBacktest(
      [{ kwp: 2, days: Array.from({ length: 20 }, () => shadedDay()) }],
      false
    );
    expect(shaded.verdict.used).toBe(true);
    expect(shaded.verdict.after).toBeLessThan(shaded.verdict.before / 2);
    expect(shaded.tables[0]!.days).toBe(20);
  });
});

// --- the last hour -------------------------------------------------------

describe('steering with the last hour', () => {
  const four = (w: number): number[] => [w, w, w, w];

  it('gives measured ÷ expected, pulled to 1 and within limits', () => {
    expect(nowRatio(four(200), four(100), 2)).toBeCloseTo(120 / 220, 9);
    expect(nowRatio(four(2000), four(0), 2)).toBe(0.3);
    expect(nowRatio(four(100), four(1000), 2)).toBe(1.5);
  });

  it('does not steer with hardly any sun or an unknown quarter', () => {
    expect(nowRatio(four(19), four(0), 2)).toBeNull(); // < 20 Wh
    expect(nowRatio(four(200), [100, null, 100, 100], 2)).toBeNull();
    expect(nowRatio([200], [100], 2)).toBeNull();
  });

  it('fades out over three hours', () => {
    expect(nowFactor(0.5, 0)).toBe(0.5);
    expect(nowFactor(0.5, 8)).toBeCloseTo(1 - 0.5 / Math.E, 9);
    expect(nowFactor(0.5, 12)).toBe(1);
    expect(nowFactor(null, 0)).toBe(1);
  });

  it('judges the kept rows against the meter, after ten days', () => {
    const row = { from: 0, e: Array<number>(16).fill(200) };
    const day = nowcastDay([row], () => 100, 2)!;
    expect(day.before).toBeCloseTo(0.3, 9); // 100 W × 3 h
    expect(day.after).toBeLessThan(0.22);
    expect(nowcastDay([row], () => null, 2)).toBeNull();
    // After 16:00 nothing is known: too little to judge.
    expect(nowcastDay([row], t => (t < 9 * 900 ? 100 : null), 2)).toBeNull();
    const nine = Array.from({ length: 12 }, (_, i) => (i < 9 ? day : null));
    expect(nowcastVerdict(nine, false)).toMatchObject({
      used: false,
      days: 9,
      why: 'few',
    });
    expect(nowcastVerdict([...nine, day], false).used).toBe(true);
  });

  it('reads a kept row, and nothing from a damaged one', () => {
    const e = Array<number>(16).fill(1);
    expect(parseLiveRow(JSON.stringify({ from: 900, e }))).toEqual({
      from: 900,
      e,
    });
    expect(parseLiveRow('{"from":900,"e":[1]}')).toBeNull();
    expect(parseLiveRow('x')).toBeNull();
    expect(parseLiveRow(null)).toBeNull();
  });

  it('measures the last quarters; unknown when a reading hangs', () => {
    const s = new SqliteStorage(sqlite, null);
    const a = s.ensureSignal(signal('a/measure_power'), DAY0);
    const b = s.ensureSignal(signal('b/measure_power'), DAY0);
    const t = DAY0 + 12 * 3600;
    for (let k = -4; k < 4; k++) {
      s.writeAggregates('quarter', [
        agg(a, t + k * 900, 100),
        agg(b, t + k * 900, 39, k >= 0),
      ]);
    }
    const src = [
      { key: 'a/measure_power', maxW: 2000 },
      { key: 'b/measure_power', maxW: 2000 },
    ];
    // Plug b stands at exactly 39 W from 12:00: after an hour not trusted.
    expect(measuredQuartersW(s, src, t, 4)).toEqual([139, 139, 139, null]);
    expect(measuredQuartersW(s, src, t, 2, () => true)).toEqual([0, 0]);
    const skip = new Set([t + 900]);
    expect(measuredQuartersW(s, [{ ...src[0]!, skip }], t, 2)).toEqual([
      100,
      null,
    ]);
    expect(measuredQuartersW(s, src, t + 3600, 1)).toEqual([null]);
    expect(measuredQuartersW(s, [{ key: 'c/x', maxW: 1 }], t, 1)).toEqual([
      null,
    ]);
  });
});

// --- hours that do not count ---------------------------------------------

describe('hours with a full battery or no price', () => {
  function world(): SqliteStorage {
    const s = new SqliteStorage(sqlite, null);
    const soc = s.ensureSignal(signal('bat/measure_battery'), DAY0);
    const pv = s.ensureSignal(signal('pv/measure_power'), DAY0);
    for (let k = 0; k < 96; k++) {
      const ts = DAY0 + k * 900;
      const sun = k >= 40 && k < 56; // 10:00–14:00, half from 12:00
      const full = k >= 48 && k < 56;
      s.writeAggregates('quarter', [
        agg(soc, ts, full ? 95 : 60),
        agg(pv, ts, sun ? (full ? 200 : 400) : 0),
      ]);
    }
    const spots = Array<number>(96).fill(0.1);
    spots[52] = 0; // 13:00
    spots[90] = -0.02;
    s.writeContext([
      {
        ts: DAY0 - 36000,
        source: 'ems:prices',
        key: 'actual',
        value: JSON.stringify({ date: '2026-12-06', at: 0, prices: [], spots }),
      },
    ]);
    return s;
  }

  it('finds them by state: the charge at its limit, a price of zero', () => {
    const s = world();
    const bat = { socKey: 'bat/measure_battery', maxSocPct: 95 };
    const c = curtailedQuarters(s, bat, DAY0, DAY0 + 86400, AMS);
    expect(c.dc.size).toBe(8);
    expect([...hoursOf(c.dc)]).toEqual([DAY0 + 43200, DAY0 + 46800]);
    expect([...c.ac]).toEqual([DAY0 + 52 * 900, DAY0 + 90 * 900]);
    // A limit of 100 %: 95 % is not full.
    const open = { ...bat, maxSocPct: 100 };
    expect(curtailedQuarters(s, open, DAY0, DAY0 + 86400, AMS).dc.size).toBe(0);
    expect(curtailedQuarters(s, null, DAY0, DAY0 + 86400, AMS).dc.size).toBe(0);
  });

  it('leaves them out of both sides, so the factor stays', () => {
    const s = world();
    const opts = { timeZone: AMS, maxW: 2000 };
    const day = (skip?: ReadonlySet<number>) =>
      measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 86400, {
        ...opts,
        ...(skip ? { skip } : {}),
      });
    const t = Array.from(
      { length: 24 },
      (_, i) => (DAY0 + (i + 1) * 3600) * 1000
    );
    const series = {
      t,
      // 800 W/m² from 10:00 to 14:00; half of it comes out, until held back.
      values: { icon_seamless: t.map((_, i) => (i >= 10 && i < 14 ? 800 : 0)) },
    };
    const raw = (skip?: ReadonlySet<number>) =>
      dailyRaw(series, 1, DAY0 * 1000, (DAY0 + 86400) * 1000, skip)
        .icon_seamless!;
    const skip = new Set([DAY0 + 43200, DAY0 + 46800]);
    expect(day().days.get('2026-12-06')!.kwh / raw()).toBeCloseTo(0.375, 9);
    expect(day(skip).days.get('2026-12-06')!.kwh / raw(skip)).toBeCloseTo(
      0.5,
      9
    );
    // Per hour: only the hours that count.
    const hours = day(skip).hours.get('2026-12-06')!;
    expect(hours.size).toBe(22);
    expect(hours.get(DAY0 + 36000)).toBe(400);
    expect(hours.has(DAY0 + 43200)).toBe(false);
  });

  it('0.4.27: a day known per 6 hours only does not count with such an hour', () => {
    const s = new SqliteStorage(sqlite, null);
    const pv = s.ensureSignal(signal('pv/measure_power'), DAY0);
    s.writeInsights(
      [0, 200, 200, 0].map((value, k) => ({
        signalId: pv,
        ts: DAY0 + k * 21_600,
        res: 21_600,
        value,
      }))
    );
    const days = (...skip: number[]) =>
      measuredDays(s, 'pv/measure_power', DAY0, DAY0 + 86400, {
        timeZone: AMS,
        maxW: 2000,
        dark: (a, b) => b <= DAY0 + 8 * 3600 || a >= DAY0 + 17 * 3600,
        skip: new Set(skip.map(h => DAY0 + h * 3600)),
      }).days;
    expect(days().get('2026-12-06')!.kwh).toBe(2.4);
    // Full in the night: nothing to leave out of the sun.
    expect(days(2, 22).get('2026-12-06')!.kwh).toBe(2.4);
    expect(days(13).size).toBe(0);
  });
});

// --- the advice ---------------------------------------------------

describe('how much of the expected sun came', () => {
  it('gives the share in total and on 9 of 10 days, from 14 days on', () => {
    expect(quantile([4, 1, 2, 3], 0.5)).toBe(2.5);
    const list = Array.from({ length: 20 }, (_, i) => ({
      pred: 2,
      meas: i % 10 === 0 ? 0.8 : 2.1,
    }));
    const few = solarShare(list.slice(0, 13));
    expect(few).toMatchObject({ days: 13, need: 14, meanPct: null });
    const s = solarShare(list);
    expect(s).toMatchObject({ days: 20, meanPct: 99, p50: 105, of: 6, hit: 6 });
    expect(s.p10).toBeLessThan(100);
    // A dark day says nothing in %.
    expect(solarShare([...list, { pred: 0.1, meas: 0 }]).days).toBe(20);
  });
});

describe('which percentage would have earned the most', () => {
  const days = (
    n: number,
    net: (i: number, p: number) => number
  ): ReplayDay[] =>
    Array.from({ length: n }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      net: {
        ...Object.fromEntries(REPLAY_PCTS.map(p => [p, net(i, p)])),
        m: 2.9,
      },
    }));

  it('waits for 14 days', () => {
    expect(euroAdvice([], 100)).toMatchObject({
      days: 0,
      best: null,
      why: 'few',
    });
    const a = euroAdvice(
      days(13, (_, p) => (p === 75 ? 2.9 : 3)),
      100
    );
    expect(a).toMatchObject({ days: 13, best: 75, change: false, why: 'few' });
  });

  it('advises a percentage that was clearly cheaper', () => {
    const a = euroAdvice(
      days(15, (i, p) => (p === 75 ? 2.95 + (i % 3) * 0.005 : 3)),
      100
    );
    expect(a).toMatchObject({
      best: 75,
      gain: 0.045,
      wins: 15,
      change: true,
      why: 'better',
      perfect: 0.055,
    });
    expect(a.extra).toEqual({ 50: 0.045, 75: 0, 100: 0.045, 125: 0.045 });
  });

  it('leaves it when it is the best, makes cents or is luck', () => {
    const same = euroAdvice(
      days(15, () => 3),
      100
    );
    expect(same).toMatchObject({ best: 100, change: false, why: 'best' });
    const cents = euroAdvice(
      days(15, (_, p) => (p === 50 ? 2.99 : 3)),
      100
    );
    expect(cents).toMatchObject({ best: 50, change: false, why: 'small' });
    const luck = euroAdvice(
      days(15, (i, p) => (p === 125 && i === 3 ? 1 : 3)),
      100
    );
    expect(luck).toMatchObject({ best: 125, change: false, why: 'unsure' });
    // A setting far from what was worked out cannot be compared.
    expect(
      euroAdvice(
        days(15, () => 3),
        0
      ).why
    ).toBe('far');
    expect(
      euroAdvice(
        days(15, () => 3),
        90
      ).why
    ).toBe('best');
  });
});

// --- the service --------------------------------------------------------------

describe('SolarService with the corrections', () => {
  const H = 3_600_000;
  const NOW = Date.parse('2026-12-06T12:00:00Z'); // Sunday 13:00
  const PLANE = {
    name: 'Dak',
    kwp: 2,
    tilt: 45,
    compass: 93,
    kind: 'ac',
    measured: { deviceId: 'pv', capability: 'measure_power' },
  };

  /** Expected 100 W/m² from 08:00 to 15:00 UTC, the same every day. */
  function answer(variable: string, startMs: number, hours: number): unknown {
    const time = Array.from(
      { length: hours },
      (_, i) => startMs / 1000 + i * 3600
    );
    const hourly: Record<string, unknown> = { time };
    for (const m of SOLAR_MODELS) {
      hourly[`${variable}_${m}`] = time.map(x => {
        const h = new Date(x * 1000).getUTCHours();
        return h >= 9 && h <= 15 ? 100 : 0;
      });
    }
    return { hourly };
  }

  /** The roof gives nothing in the first two hours with `shade`. */
  function setup(opts: { shade: boolean; days?: number }) {
    const storage = new SqliteStorage(sqlite, null);
    const id = storage.ensureSignal(signal('pv/measure_power'), DAY0);
    const w = (slot: number): number =>
      slot < 36 || slot >= 64 ? 0 : opts.shade && slot < 44 ? 0 : 140;
    for (let k = 1; k <= (opts.days ?? 25); k++) {
      const d = DAY0 - k * 86400;
      storage.writeAggregates(
        'quarter',
        Array.from({ length: 96 }, (_, s) => agg(id, d + s * 900, w(s)))
      );
    }
    const deps: SolarDeps = {
      settings: () => ({
        get: k => (k === SOLAR_PLANES_KEY ? [PLANE] : null),
      }),
      storage: () => storage,
      location: () => LOC,
      battery: () => null,
      fetch: async url => {
        const q = new URL(url).searchParams;
        const start = Date.parse(`${q.get('start_date')}T00:00:00Z`);
        const body = url.includes('temperature_2m')
          ? {}
          : url.includes('previous-runs')
            ? answer(
                GTI_DAY1,
                start,
                (Date.parse(`${q.get('end_date')}T00:00:00Z`) - start) / H + 24
              )
            : answer(GTI, Date.parse('2026-12-06T00:00:00Z'), 72);
        return { ok: true, status: 200, json: async () => body };
      },
      timeZone: () => AMS,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    };
    return { storage, id, deps, service: new SolarService(deps) };
  }
  const morning = NOW + 20 * H; // Monday 09:00 local

  it('uses the table per sun position when it was better', async () => {
    const { service, storage } = setup({ shade: true });
    await service.runOnce();
    const st = service.status();
    expect(st.lastError).toBeNull();
    const p = st.correction!.position!;
    expect(p).toMatchObject({ used: true, days: 15, why: 'better' });
    expect(p.after).toBeLessThan(p.before / 2);
    expect(st.correction!.now).toMatchObject({ used: false, why: 'few' });
    expect(st.correction!.maskedHours).toBe(0);
    expect(st.share).toMatchObject({ days: 20, meanPct: 100, p10: 100 });
    const q = service.quarters(morning, 24)!;
    expect(q.route).toContain('geleerd uit 14 dagen; per zonnestand');
    // 09:30 local: the day factor alone says 100 W; hardly any comes.
    expect(q.ac[2]).toBeLessThan(25);
    expect(q.ac[16]).toBeGreaterThan(125);
    // The day as a whole keeps its total (5 hours × 140 W).
    expect(st.planes[0]!.tomorrowKwh).toBeCloseTo(0.7, 1);
    // One row for the hour: what was expected, to judge the steering later.
    const rows = storage.readContextFor(['ems:solar'], 0, 2e9, 'live');
    expect(rows).toHaveLength(1);
    const row = parseLiveRow(rows[0]!.value)!;
    expect(row.from).toBe(NOW / 1000 - 3600);
    await service.runOnce();
    expect(storage.readContextFor(['ems:solar'], 0, 2e9, 'live')).toHaveLength(
      1
    );
  });

  it('changes nothing when the panels follow the forecast', async () => {
    const { service } = setup({ shade: false });
    await service.runOnce();
    const c = service.status().correction!;
    expect(c.position).toMatchObject({ used: false, days: 15 });
    const q = service.quarters(morning, 24)!;
    expect(q.route).toBe(
      'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 14 dagen; verwachting van 13:00)'
    );
    expect(q.ac[8]).toBeCloseTo(140, 6);
  });

  it('looks back once for what an older version stored, and keeps its factor until then', async () => {
    const a = setup({ shade: true });
    await a.service.runOnce();
    const now = JSON.parse(a.storage.getMeta(SOLAR_META_KEY)!);
    expect(now.v).toBe(BACKTEST_VERSION);
    delete now.v;
    delete now.correction;
    a.storage.setMeta(SOLAR_META_KEY, JSON.stringify(now));
    const urls: string[] = [];
    let archive = false;
    const b = new SolarService({
      ...a.deps,
      fetch: async (url, init) => {
        urls.push(url);
        if (url.includes('previous-runs') && !archive) throw new Error('down');
        return a.deps.fetch(url, init);
      },
    });
    await b.runOnce();
    expect(urls.filter(u => u.includes('previous-runs'))).toHaveLength(1);
    expect(b.status().correction).toBeNull();
    expect(b.quarters(morning, 1)!.route).toContain('geleerd uit 14 dagen');
    archive = true;
    await b.runOnce();
    expect(b.status().correction!.position!.used).toBe(true);
    await b.runOnce();
    expect(urls.filter(u => u.includes('previous-runs'))).toHaveLength(2);
  });

  it('steers with the last hour once its own rows prove it', async () => {
    const { service, storage, id } = setup({ shade: false });
    // Twelve days on which the app expected twice what came.
    for (let k = 1; k <= 12; k++) {
      const from = DAY0 - k * 86400 + 11 * 3600;
      storage.writeContext([
        {
          ts: from + 3600,
          source: 'ems:solar',
          key: 'live',
          value: JSON.stringify({ from, e: Array<number>(16).fill(280) }),
        },
      ]);
    }
    // Today the last hour gave 70 W where 140 W was expected.
    for (let k = 1; k <= 4; k++) {
      storage.writeAggregates('quarter', [agg(id, NOW / 1000 - k * 900, 70)]);
    }
    await service.runOnce();
    expect(service.status().correction!.now).toMatchObject({
      used: true,
      days: 12,
      why: 'better',
    });
    const q = service.quarters(NOW, 16)!;
    const ratio = (70 + 20) / (140 + 20);
    expect(q.route).toContain('; laatste uur × 0,6');
    expect(q.ac[0]).toBeCloseTo(140 * ratio, 6);
    expect(q.ac[4]).toBeGreaterThan(q.ac[0]!);
    expect(service.status().correction!.ratio).toBeCloseTo(ratio, 9);
    // At night (the day forecast of 00:20) it stays out of the way.
    expect(service.quarters(NOW + 11 * H, 4)!.route).not.toContain('laatste');
  });

  it('does not learn from panels on a full battery, also when the battery is known later', async () => {
    const a = setup({ shade: false });
    const soc = a.storage.ensureSignal(signal('bat/measure_battery'), DAY0);
    // Every day full from 13:00, and the panels on it then give half.
    for (let k = 1; k <= 25; k++) {
      const d = DAY0 - k * 86400;
      a.storage.writeAggregates(
        'quarter',
        Array.from({ length: 96 }, (_, s) =>
          agg(soc, d + s * 900, s < 52 ? 60 : 100)
        )
      );
      a.storage.writeAggregates(
        'quarter',
        Array.from({ length: 12 }, (_, i) => agg(a.id, d + (52 + i) * 900, 70))
      );
    }
    let known = false;
    const dc = new SolarService({
      ...a.deps,
      settings: () => ({
        get: k => (k === SOLAR_PLANES_KEY ? [{ ...PLANE, kind: 'dc' }] : null),
      }),
      battery: () =>
        known ? { socKey: 'bat/measure_battery', maxSocPct: 100 } : null,
    });
    await dc.runOnce();
    const f0 = dc.status().planes[0]!.factors!.icon_seamless!;
    expect(dc.status().correction).toMatchObject({
      maskedHours: 0,
      battery: false,
    });
    expect(f0).toBeLessThan(0.6);
    known = true;
    await dc.runOnce();
    expect(dc.status().planes[0]!.factors!.icon_seamless).toBeCloseTo(0.7, 9);
    expect(dc.status().correction).toMatchObject({
      maskedHours: 25 * 3,
      battery: true,
    });
  });
});
