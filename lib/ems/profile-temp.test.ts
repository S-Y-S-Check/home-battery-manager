import { describe, expect, it } from 'vitest';
import type { DayLoad, LearnResult } from './learner';
import { localTime } from './planner';
import {
  dayMeanTemps,
  fitTemperature,
  mergeTempLog,
  pastTempsDue,
  PAST_RETRY_MS,
  profileMeanW,
  readTempLog,
  TEMP,
  TEMP_OFF,
  tempDays,
  temperatureAdjust,
  temperatureInput,
  tempPlanDays,
  walkForwardTempGain,
  type TempDay,
  type TempFit,
} from './profile-temp';

const AMS = 'Europe/Amsterdam';
const H = 3_600_000;

/** A seeded random number (mulberry32) and a normal value from it. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const normal = (r: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

const dateAt = (i: number): string =>
  new Date(Date.UTC(2026, 10, 9 + i, 12)).toISOString().slice(0, 10);
const wdOf = (date: string): string =>
  localTime(Date.parse(`${date}T12:00:00Z`), AMS).wd;

/**
 * A made-up house: `baseW` on a working day, 80 W more in the weekend,
 * `perC` W more per degree below 15, and noise per day.
 */
function house(opts: {
  days: number;
  perC: number;
  seed: number;
  noiseW?: number;
  temp?: (i: number, r: () => number) => number;
}): { learn: LearnResult; temps: Map<string, number> } {
  const r = rng(opts.seed);
  const temps = new Map<string, number>();
  const days: DayLoad[] = [];
  for (let i = 0; i < opts.days; i++) {
    const date = dateAt(i);
    const wd = wdOf(date);
    const t = opts.temp
      ? opts.temp(i, r)
      : Math.round((5 + 6 * Math.sin(i / 3) + 2 * normal(r)) * 10) / 10;
    temps.set(date, t);
    const weekend = wd === 'Sat' || wd === 'Sun';
    const meanW =
      380 +
      (weekend ? 80 : 0) +
      opts.perC * (15 - t) +
      (opts.noiseW ?? 40) * normal(r);
    days.push({
      date,
      wd,
      // A day shape around the mean: the fit only looks at the mean.
      load: Array.from({ length: 96 }, (_, q) =>
        Math.max(0, meanW * (1 + 0.5 * Math.sin((q / 96) * 2 * Math.PI)))
      ),
      fallbackQuarters: 0,
      badQuarters: 0,
      source: 'quarters',
    });
  }
  const flat = Array<number>(96).fill(400);
  return {
    learn: {
      profile: { werkdag: flat, weekend: flat },
      days,
      used: days.map(d => d.date),
      skipped: [],
      n: { werkdag: 0, weekend: 0 },
      short: [],
    },
    temps,
  };
}

const fitOf = (h: ReturnType<typeof house>, wasOn?: boolean): TempFit =>
  fitTemperature(tempDays(h.learn, h.temps, AMS, 7), wasOn);

describe('dayMeanTemps', () => {
  const hours = (fromIso: string, n: number, temp = 5) =>
    Array.from({ length: n }, (_, i) => ({
      t: Date.parse(fromIso) + i * H,
      temp: temp + (i % 2),
    }));

  it('gives the mean per local date, only for days with 20 hours or more', () => {
    // From 00:00 GMT: the first local day has 23 hours, the last one 1.
    const m = dayMeanTemps(hours('2026-12-17T00:00:00Z', 72), AMS);
    expect([...m.keys()]).toEqual(['2026-12-17', '2026-12-18', '2026-12-19']);
    expect(m.get('2026-12-18')).toBe(5.5);
    // 19 hours of a day: no value.
    expect(dayMeanTemps(hours('2026-12-17T04:00:00Z', 19), AMS).size).toBe(0);
    expect(dayMeanTemps(hours('2026-12-17T03:00:00Z', 20), AMS).size).toBe(1);
  });

  it('a day of 23 and one of 25 hours (summer time) both count', () => {
    const spring = dayMeanTemps(hours('2026-03-28T23:00:00Z', 23), AMS);
    expect([...spring.keys()]).toEqual(['2026-03-29']);
    const autumn = dayMeanTemps(hours('2026-10-24T22:00:00Z', 25), AMS);
    expect([...autumn.keys()]).toEqual(['2026-10-25']);
    expect(autumn.get('2026-10-25')).toBe(5.5);
  });

  it('hours without a temperature do not count', () => {
    const list = hours('2026-12-17T23:00:00Z', 24).map((h, i) => ({
      ...h,
      temp: i < 5 ? null : h.temp,
    }));
    expect(dayMeanTemps(list, AMS).size).toBe(0);
  });
});

describe('the temperature log', () => {
  it('keeps at most 120 days, the newest value per date, a week ahead', () => {
    const days = new Map<string, number>();
    for (let i = -200; i <= 30; i++) {
      days.set(
        new Date(Date.UTC(2026, 11, 19 + i, 12)).toISOString().slice(0, 10),
        i / 10
      );
    }
    const raw = mergeTempLog(null, days, '2026-12-19', '2026-12-19');
    const log = readTempLog(raw);
    expect(log.days.size).toBe(TEMP.KEEP_DAYS);
    expect(log.past).toBe('2026-12-19');
    const dates = [...log.days.keys()];
    expect(dates[dates.length - 1]).toBe('2026-12-26');
    expect(dates[0]).toBe('2026-08-29');
    expect(raw.length).toBeLessThan(3000);
    // A newer value replaces, the date of the past request stays.
    const again = readTempLog(
      mergeTempLog(raw, new Map([['2026-12-18', 3.14159]]), '2026-12-19')
    );
    expect(again.days.get('2026-12-18')).toBe(3.1);
    expect(again.past).toBe('2026-12-19');
    expect(again.days.size).toBe(TEMP.KEEP_DAYS);
  });

  it('a damaged or strange value is an empty log', () => {
    for (const raw of [null, '', '{', '[]', '{"v":2,"d":{"2026-12-01":3}}']) {
      expect(readTempLog(raw).days.size).toBe(0);
    }
    const log = readTempLog(
      '{"v":1,"past":7,"d":{"2026-12-01":3,"x":1,"2026-12-02":"4"}}'
    );
    expect([...log.days]).toEqual([['2026-12-01', 3]]);
    expect(log.past).toBeNull();
  });

  it('asks the past days once a day, and waits 6 hours after a failure', () => {
    expect(pastTempsDue(null, '2026-12-19', null, 0)).toBe(true);
    expect(pastTempsDue('2026-12-19', '2026-12-19', null, 0)).toBe(false);
    expect(pastTempsDue('2026-12-18', '2026-12-19', null, 0)).toBe(true);
    expect(pastTempsDue('2026-12-18', '2026-12-19', 1000, 2000)).toBe(false);
    expect(
      pastTempsDue('2026-12-18', '2026-12-19', 1000, 1000 + PAST_RETRY_MS)
    ).toBe(true);
  });
});

describe('tempDays', () => {
  it('takes the used days with a temperature, weighted as the learner', () => {
    const h = house({ days: 10, perC: 0, seed: 1 });
    h.temps.delete(dateAt(3));
    h.learn.used = h.learn.used.filter(d => d !== dateAt(5));
    h.learn.days[9]!.load[0] = null;
    h.learn.days[9]!.load[1] = 20_000; // above the learner's limit
    const days = tempDays(h.learn, h.temps, AMS, 7);
    expect(days.map(d => d.date)).toEqual([0, 1, 2, 4, 6, 7, 8, 9].map(dateAt));
    expect(days[7]!.w).toBe(1);
    expect(days[5]!.w).toBeCloseTo(Math.pow(0.5, 2 / 7), 12);
    // 9 Nov 2026 is a Monday; the 14th a Saturday.
    expect(days[0]!.kind).toBe('werkdag');
    expect(days.find(d => d.date === '2026-11-15')!.kind).toBe('weekend');
    expect(days[7]!.meanW).toBeLessThan(1000);
  });

  it('a holiday counts as a weekend day', () => {
    const h = house({ days: 50, perC: 0, seed: 1 });
    const days = tempDays(h.learn, h.temps, AMS, 7);
    // Friday 25 December 2026.
    expect(days.find(d => d.date === '2026-12-25')!.kind).toBe('weekend');
  });
});

describe('Not at home and the temperature (0.5.6)', () => {
  // 42 days at home at 5 to 8 °C, no link with the temperature. And the same
  // house with 9 days away (120 W) in a mild spell of 13 to 14 °C.
  const AWAY = [24, 25, 26, 27, 28, 29, 30, 31, 32];
  const trip = (away: readonly number[]) => {
    const h = house({
      days: 42,
      perC: 0,
      seed: 7,
      noiseW: 15,
      temp: (i, r) =>
        Math.round((away.includes(i) ? 13 + r() : 5 + 3 * r()) * 10) / 10,
    });
    for (const i of away) {
      h.learn.days[i] = {
        ...h.learn.days[i]!,
        load: Array<number>(96).fill(120),
      };
    }
    const dates = new Set(away.map(dateAt));
    return { ...h, isAway: (date: string): boolean => dates.has(date) };
  };
  const input = (h: ReturnType<typeof trip>, withAway: boolean) =>
    temperatureInput({
      smart: true,
      learn: h.learn,
      dayTemp: new Map([...h.temps, [dateAt(42), 0], [dateAt(43), 0]]),
      t0: Date.parse(`${dateAt(42)}T00:00:00Z`),
      n: 96,
      timeZone: AMS,
      halfLifeDays: 14,
      profile: h.learn.profile,
      ...(withAway ? { away: h.isAway } : {}),
    });

  it('a holiday in a mild spell is no link with the temperature', () => {
    const h = trip(AWAY);
    // Blind to the days away, the fit switches on and adds to a cold day.
    const blind = input(h, false);
    expect(blind.fit).toMatchObject({ on: true, why: 'ok', n: 42 });
    expect(blind.fit.wPerC).toBeLessThan(-30);
    expect(blind.loadAdjW![10]).toBeGreaterThan(100);
    // With them left out: the house of the 33 days at home, all cool.
    const r = input(h, true);
    expect(r.fit).toMatchObject({ on: false, why: 'flat', n: 33 });
    expect(r.loadAdjW).toBeNull();
    expect(r.fit.maxC).toBeLessThanOrEqual(8);
    // Nobody was away: the function changes nothing.
    const none = trip([]);
    expect(input(none, true)).toEqual(input(none, false));
  });

  it('away quarters are left out of a day, a day mostly away is left out', () => {
    const h = house({ days: 3, perC: 0, seed: 1 });
    const flat = (w: number): number[] => Array<number>(96).fill(w);
    h.learn.days[0]!.load = [...flat(600).slice(0, 56), ...flat(100).slice(56)];
    h.learn.days[1]!.load = [...flat(600).slice(0, 40), ...flat(100).slice(40)];
    h.learn.days[2]!.load = flat(500);
    // Away from 14:00 on the first day and from 10:00 on the second.
    const isAway = (date: string, slot: number): boolean =>
      (date === dateAt(0) && slot >= 56) || (date === dateAt(1) && slot >= 40);
    const days = tempDays(h.learn, h.temps, AMS, 7, undefined, isAway);
    expect(days.map(d => [d.date, d.meanW])).toEqual([
      [dateAt(0), 600],
      [dateAt(2), 500],
    ]);
    // Exactly half the day at home still counts.
    const half = tempDays(
      h.learn,
      h.temps,
      AMS,
      7,
      undefined,
      (date, slot) => date === dateAt(2) && slot >= 48
    );
    expect(half.map(d => d.date)).toEqual([0, 1, 2].map(dateAt));
    // Without the function: every quarter, as before.
    expect(tempDays(h.learn, h.temps, AMS, 7)[0]!.meanW).toBeCloseTo(
      (56 * 600 + 40 * 100) / 96,
      9
    );
  });
});

describe('fitTemperature: the gate', () => {
  it('a house without a relation stays off, and the plan gets nothing', () => {
    const h = house({ days: 28, perC: 0, seed: 7, noiseW: 60 });
    const fit = fitOf(h);
    expect(fit.on).toBe(false);
    expect(fit.why).toBe('no_relation');
    expect(fit.n).toBe(28);
    expect(fit.minC).toBeLessThan(fit.maxC);
    expect(
      temperatureAdjust(
        fit,
        h.temps,
        Date.parse('2026-12-07T00:00:00Z'),
        192,
        AMS,
        400
      )
    ).toBeNull();
  });

  it('of 300 made-up houses without a relation at most 1 switches on', () => {
    let on = 0;
    for (let seed = 1; seed <= 300; seed++) {
      if (fitOf(house({ days: 28, perC: 0, seed, noiseW: 60 })).on) on++;
    }
    expect(on).toBeLessThanOrEqual(1);
  });

  it('the owner\u2019s kind of house (+1 W per degree, noise) stays off', () => {
    const fit = fitOf(house({ days: 28, perC: -1, seed: 11, noiseW: 70 }));
    expect(fit.on).toBe(false);
  });

  it('40 W per degree: seen from 21 days, on from 25, slope within 25 %', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const few = fitOf(house({ days: 20, perC: 40, seed }));
      expect(few.on).toBe(false);
      expect(few.why).toBe('few_days');
      expect(few.n).toBe(20);
      // The gate is open from day 21; the plan waits until it was also open
      // on the days up to 2 and up to 4 days ago.
      for (const days of [21, 24]) {
        const h = house({ days, perC: 40, seed });
        const seen = fitOf(h);
        expect(seen.why).toBe('wait');
        expect(seen.on).toBe(false);
        expect(-seen.wPerC).toBeGreaterThan(30);
        expect(seen.gainPct).toBeGreaterThanOrEqual(5);
        h.temps.set('2026-12-07', -8);
        expect(
          temperatureAdjust(
            seen,
            h.temps,
            Date.parse('2026-12-07T00:00:00Z'),
            96,
            AMS,
            400
          )
        ).toBeNull();
        // Already on (the run before): no second wait.
        expect(fitOf(h, true).why).toBe('ok');
      }
      const fit = fitOf(house({ days: 25, perC: 40, seed }));
      expect(fit.why).toBe('ok');
      expect(fit.on).toBe(true);
      expect(-fit.wPerC).toBeGreaterThan(30);
      expect(-fit.wPerC).toBeLessThan(50);
      expect(fit.gainPct).toBeGreaterThanOrEqual(5);
      expect(fit.n).toBe(25);
      expect(fit.refC.werkdag).not.toBeNull();
      expect(fit.refC.weekend).not.toBeNull();
    }
  });

  it('a clear but small relation (under 12 W per degree) stays off', () => {
    // Hardly any noise: the slope is far beyond 3 times its uncertainty and
    // the forecast gets better with it, only the size is too small.
    const small = house({ days: 28, perC: 8, seed: 2, noiseW: 5 });
    const fit = fitOf(small);
    expect(-fit.wPerC).toBeGreaterThan(7);
    expect(-fit.wPerC).toBeLessThan(9);
    expect(-fit.wPerC).toBeGreaterThan(10 * fit.se);
    expect(fit.on).toBe(false);
    expect(fit.why).toBe('no_relation');
    // Not kept on either.
    expect(fitOf(small, true).on).toBe(false);
    expect(TEMP.MIN_W_PER_C).toBe(12);
    const enough = fitOf(house({ days: 28, perC: 16, seed: 2, noiseW: 5 }));
    expect(enough.why).toBe('ok');
    expect(enough.on).toBe(true);
  });

  it('about equally warm for weeks: flat, nothing to learn', () => {
    const fit = fitOf(
      house({ days: 28, perC: 40, seed: 3, temp: (i, r) => 6 + r() * 2 })
    );
    expect(fit.on).toBe(false);
    expect(fit.why).toBe('flat');
    // The same temperature every day: no slope at all.
    const same = fitOf(house({ days: 28, perC: 40, seed: 3, temp: () => 6 }));
    expect(same.why).toBe('flat');
    expect(same.wPerC).toBe(0);
  });

  it('warmer means more (cooling) stays off in 0.5.6', () => {
    const fit = fitOf(house({ days: 28, perC: -15, seed: 3 }));
    expect(fit.wPerC).toBeGreaterThan(10);
    expect(fit.on).toBe(false);
    expect(fit.why).toBe('no_relation');
  });

  it('a relation that does not help the forecast stays off (no_gain)', () => {
    // Cold only in the first two weeks, with more use; after that the
    // temperature barely moves, so the slope cannot help the later days.
    const days: TempDay[] = Array.from({ length: 28 }, (_, i) => {
      const cold = i < 14 && i % 2 === 0;
      return {
        date: dateAt(i),
        kind: 'werkdag' as const,
        tempC: cold ? 0 : 8 + (i % 3) * 0.2,
        meanW: (cold ? 600 : 400) + (i >= 14 ? (i % 2 ? 90 : -90) : 0),
        w: 1,
      };
    });
    const fit = fitTemperature(days);
    expect(fit.wPerC).toBeLessThan(0);
    expect(fit.why).toBe('no_gain');
    expect(fit.on).toBe(false);
    expect(fit.gainPct).not.toBeNull();
    expect(fit.gainPct!).toBeLessThan(5);
  });

  it('once on it stays on a little below the gate (no flipping)', () => {
    // A weak relation: found a seed where the strict gate says no.
    let seen = 0;
    for (let seed = 1; seed <= 400 && seen < 3; seed++) {
      const h = house({ days: 28, perC: 16, seed, noiseW: 110 });
      const strict = fitOf(h);
      const kept = fitOf(h, true);
      // Staying on is never stricter than switching on.
      if (strict.on) expect(kept.on).toBe(true);
      // Below the gate itself, not only waiting for the confirmation.
      if (!strict.on && strict.why !== 'wait' && kept.on) {
        seen++;
        expect(-kept.wPerC).toBeGreaterThanOrEqual(TEMP.OFF_T * kept.se);
        expect(-kept.wPerC).toBeGreaterThanOrEqual(TEMP.MIN_W_PER_C);
        expect(kept.gainPct!).toBeGreaterThanOrEqual(0);
      }
    }
    expect(seen).toBe(3);
    // Without a relation it does not stay on either.
    expect(
      fitOf(house({ days: 28, perC: 0, seed: 7, noiseW: 60 }), true).on
    ).toBe(false);
  });

  it('the check needs 7 days forecast from 14 or more before them', () => {
    const h = house({ days: 20, perC: 40, seed: 2 });
    expect(walkForwardTempGain(tempDays(h.learn, h.temps, AMS, 7))).toBeNull();
    const h2 = house({ days: 24, perC: 40, seed: 2 });
    const g = walkForwardTempGain(tempDays(h2.learn, h2.temps, AMS, 7))!;
    expect(g.testDays).toBe(10);
    expect(g.gain).toBeGreaterThan(0.3);
  });
});

describe('temperatureAdjust', () => {
  const fit: TempFit = {
    on: true,
    why: 'ok',
    wPerC: -40,
    se: 4,
    n: 28,
    minC: -2,
    maxC: 12,
    refC: { werkdag: 6, weekend: 5 },
    gainPct: 40,
  };
  // Friday 18 Dec 2026 23:00 local: 4 quarters of Friday, then Saturday.
  const t0 = Date.parse('2026-12-18T22:00:00Z');
  const temps = new Map([
    ['2026-12-18', 4],
    ['2026-12-19', 7],
    ['2026-12-20', -10],
  ]);

  it('slope times the difference with the usual day, the same all day', () => {
    const adj = temperatureAdjust(fit, temps, t0, 104, AMS, 1000)!;
    expect(adj).toHaveLength(104);
    // Friday 4 °C against 6 usual: 2 colder, 80 W more.
    expect(adj.slice(0, 4)).toEqual([80, 80, 80, 80]);
    // Saturday 7 °C against 5 usual for a weekend day: 80 W less.
    expect(new Set(adj.slice(4, 100))).toEqual(new Set([-80]));
    // Sunday −10 °C: 600 W more, limited to 30 % of the profile's mean.
    expect(adj.slice(100)).toEqual([300, 300, 300, 300]);
  });

  it('is limited to 30 % of the profile mean, both ways', () => {
    const cold = temperatureAdjust(fit, temps, t0, 200, AMS, 400)!;
    expect(Math.max(...cold)).toBe(120);
    expect(Math.min(...cold)).toBe(-80);
    const warm = temperatureAdjust(
      fit,
      new Map([['2026-12-19', 30]]),
      t0,
      100,
      AMS,
      400
    )!;
    expect(Math.min(...warm)).toBe(-120);
  });

  it('a holiday uses the weekend reference', () => {
    const adj = temperatureAdjust(
      fit,
      new Map([['2026-12-18', 6]]),
      t0,
      4,
      AMS,
      1000,
      new Set(['2026-12-18'])
    )!;
    expect(adj).toEqual([-40, -40, -40, -40]);
  });

  it('gate closed, no temperature or nothing to change: null', () => {
    for (const why of [
      'off',
      'few_days',
      'flat',
      'no_relation',
      'no_gain',
    ] as const) {
      expect(
        temperatureAdjust({ ...fit, on: false, why }, temps, t0, 104, AMS, 1000)
      ).toBeNull();
    }
    expect(temperatureAdjust(fit, new Map(), t0, 104, AMS, 1000)).toBeNull();
    expect(
      temperatureAdjust(fit, new Map([['2026-12-18', 6]]), t0, 4, AMS, 1000)
    ).toBeNull();
    expect(temperatureAdjust(fit, temps, t0, 104, AMS, 0)).toBeNull();
    expect(temperatureAdjust(fit, temps, t0, 0, AMS, 1000)).toBeNull();
    // A fit that says "on" with a slope the wrong way is not used.
    expect(
      temperatureAdjust({ ...fit, wPerC: 40 }, temps, t0, 104, AMS, 1000)
    ).toBeNull();
  });

  it('a day without a temperature gets 0, never a gap', () => {
    const adj = temperatureAdjust(
      fit,
      new Map([['2026-12-18', 4]]),
      t0,
      8,
      AMS,
      1000
    )!;
    expect(adj).toEqual([80, 80, 80, 80, 0, 0, 0, 0]);
    expect(adj.every(x => Object.is(x, 0) || x !== 0)).toBe(true);
  });

  it('gives the kWh per day of the plan for the page', () => {
    const adj = temperatureAdjust(fit, temps, t0, 104, AMS, 1000);
    expect(tempPlanDays(adj, temps, t0, AMS)).toEqual([
      { date: '2026-12-18', tempC: 4, kwh: 0.1 },
      { date: '2026-12-19', tempC: 7, kwh: -1.9 },
      { date: '2026-12-20', tempC: -10, kwh: 0.3 },
    ]);
    expect(tempPlanDays(null, temps, t0, AMS)).toEqual([]);
  });
});

describe('temperatureInput: the one call for the plan run', () => {
  const t0 = Date.parse('2026-12-07T00:00:00Z');
  const args = (h: ReturnType<typeof house>, smart = true) => ({
    smart,
    learn: h.learn,
    dayTemp: h.temps,
    t0,
    n: 192,
    timeZone: AMS,
    halfLifeDays: 7,
    profile: h.learn.profile,
  });

  it('switch off: nothing, whatever the house', () => {
    const r = temperatureInput(
      args(house({ days: 28, perC: 40, seed: 1 }), false)
    );
    expect(r.loadAdjW).toBeNull();
    expect(r.fit).toBe(TEMP_OFF);
    expect(r.view).toEqual({ ...TEMP_OFF, days: [] });
    expect(r.fit.why).toBe('off');
  });

  it('gate closed (too few days, flat, no relation): exactly no input', () => {
    const cases = [
      house({ days: 12, perC: 40, seed: 1 }),
      house({ days: 28, perC: 40, seed: 3, temp: () => 6 }),
      house({ days: 28, perC: 0, seed: 7, noiseW: 60 }),
    ];
    const whys = cases.map(h => {
      // Temperatures for the days of the plan too.
      h.temps.set('2026-12-07', -8).set('2026-12-08', -8);
      const r = temperatureInput(args(h));
      expect(r.loadAdjW).toBeNull();
      expect(r.fit.on).toBe(false);
      expect(r.view.days).toEqual([]);
      return r.fit.why;
    });
    expect(whys).toEqual(['few_days', 'flat', 'no_relation']);
  });

  it('seen but not yet confirmed (wait): exactly no input', () => {
    const h = house({ days: 22, perC: 40, seed: 1 });
    h.temps.set('2026-12-07', -8).set('2026-12-08', -8);
    const r = temperatureInput(args(h));
    expect(r.fit.why).toBe('wait');
    expect(r.loadAdjW).toBeNull();
    expect(r.view.days).toEqual([]);
    // The run before had it on: it counts.
    expect(
      temperatureInput({ ...args(h), wasOn: true }).loadAdjW
    ).not.toBeNull();
  });

  it('a house with 40 W per degree: the cold days of the plan count more', () => {
    const h = house({ days: 28, perC: 40, seed: 1 });
    h.temps.set('2026-12-07', -3).set('2026-12-08', -3).set('2026-12-09', -3);
    const r = temperatureInput(args(h));
    expect(r.fit.on).toBe(true);
    expect(r.loadAdjW).toHaveLength(192);
    // 30 % of the 400 W profile at most.
    expect(Math.max(...r.loadAdjW!)).toBe(120);
    expect(r.view.days.map(d => d.date)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
    ]);
    expect(r.view.days[1]).toEqual({ date: '2026-12-08', tempC: -3, kwh: 2.9 });
    expect(r.view.wPerC).toBe(r.fit.wPerC);
  });

  it('profileMeanW: the mean of what the profile has', () => {
    expect(
      profileMeanW({ werkdag: [100, null, 300], weekend: [null, 500] })
    ).toBe(300);
    expect(profileMeanW({ werkdag: [null], weekend: [] })).toBe(0);
  });
});

// A season as the app sees it: a look every day on the last 28 days (half
// weight after 7), with the hysteresis, on days that come in spells. One
// look on independent days (the 300 houses above) says little about this.
describe('fitTemperature: a season of daily looks', () => {
  const SEASON = 120;
  const kindAt = (i: number): 'werkdag' | 'weekend' => {
    const wd = wdOf(dateAt(i));
    return wd === 'Sat' || wd === 'Sun' ? 'weekend' : 'werkdag';
  };
  /** Values in spells: each day `phi` of the day before, spread `sd`. */
  const spells = (r: () => number, phi: number, sd: number): number[] => {
    const out: number[] = [];
    let x = sd * normal(r);
    for (let i = 0; i < SEASON; i++) {
      x = phi * x + sd * Math.sqrt(1 - phi * phi) * normal(r);
      out.push(x);
    }
    return out;
  };
  const look = (temp: number[], use: number[], end: number): TempDay[] => {
    const out: TempDay[] = [];
    for (let i = Math.max(0, end - 27); i <= end; i++) {
      out.push({
        date: dateAt(i),
        kind: kindAt(i),
        meanW: use[i]! + (kindAt(i) === 'weekend' ? 80 : 0),
        tempC: Math.round(temp[i]! * 10) / 10,
        w: Math.pow(0.5, (end - i) / 7),
      });
    }
    return out;
  };
  /** Per house the days it was on, from the first look with 21 days. */
  const season = (
    houses: number,
    make: (r: () => number) => { temp: number[]; use: number[] }
  ): { ever: number; onDays: number; first: number[] } => {
    let ever = 0;
    let onDays = 0;
    const first: number[] = [];
    for (let s = 1; s <= houses; s++) {
      const { temp, use } = make(rng(s * 7919));
      let was = false;
      let at = 0;
      for (let end = 20; end < SEASON; end++) {
        was = fitTemperature(look(temp, use, end), was).on;
        if (was) {
          onDays++;
          if (at === 0) at = end + 1;
        }
      }
      if (at > 0) ever++;
      first.push(at);
    }
    return { ever, onDays, first };
  };

  // Measured on 200 such houses: without the smallest slope and the
  // confirmation 53 % switched on at some time; with the smallest slope
  // alone 9 %, with the confirmation alone 28 %, with both 4 %.
  it('no link, weather and use in spells: under 6 % ever switch on', () => {
    const r = season(120, g => ({
      temp: spells(g, 0.8, 4).map(x => 6 + x),
      use: spells(g, 0.6, 40).map(x => 380 + x),
    }));
    expect(r.ever).toBeLessThanOrEqual(7);
    expect(r.onDays / (120 * 100)).toBeLessThan(0.003);
  });

  // On 200 houses: without both 52 %; the smallest slope alone 16 %, the
  // confirmation alone 14 %, both 2.5 %.
  it('no link, autumn (colder and more light every day): 5 % at most', () => {
    const r = season(120, g => ({
      temp: spells(g, 0.8, 3).map((x, i) => 12 - 0.15 * i + x),
      use: spells(g, 0, 40).map((x, i) => 380 + 2 * i + x),
    }));
    expect(r.ever).toBeLessThanOrEqual(6);
    expect(r.onDays / (120 * 100)).toBeLessThan(0.003);
  });

  it('40 W per degree in the same weather: on at day 25 and it stays on', () => {
    const r = season(40, g => {
      const temp = spells(g, 0.8, 4).map(x => 6 + x);
      return {
        temp,
        use: spells(g, 0.6, 40).map((x, i) => 380 + x - 40 * (temp[i]! - 6)),
      };
    });
    expect(r.ever).toBe(40);
    const first = [...r.first].sort((a, b) => a - b);
    expect(first[20]).toBe(25);
    expect(first[36]).toBeLessThanOrEqual(28);
    // 96 of the 100 looks at most (4 days of waiting).
    expect(r.onDays / (40 * 100)).toBeGreaterThan(0.9);
  });
});
