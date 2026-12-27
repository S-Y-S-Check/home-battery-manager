import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Run } from './appliances';
import { dayKind } from './holidays';
import { LEARN_B_CONFIG, type DayLoad, type LearnResult } from './learner';
import { localTime } from './planner';
import {
  CALM,
  CALM_META,
  calmProfile,
  lessLayer,
  runQuarters,
  tuneProfile,
  walkForwardGain,
  type RunQuarter,
} from './profile-calm';

const AMS = 'Europe/Amsterdam';
const CFG = {
  halfLifeDays: LEARN_B_CONFIG.halfLifeDays,
  houseMaxW: LEARN_B_CONFIG.houseMaxW,
};
const BOTH = { cap: true, runs: true };
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A seeded random number in [0, 1). */
function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

function dateFrom(first: string, k: number): { date: string; wd: string } {
  const d = new Date(Date.parse(`${first}T12:00:00Z`) + k * 86400000);
  return { date: d.toISOString().slice(0, 10), wd: WD[d.getUTCDay()]! };
}

/** `n` days from `first` (a Monday in winter time), W per quarter from `at`. */
function makeDays(
  n: number,
  at: (day: number, slot: number) => number | null,
  first = '2026-11-09'
): DayLoad[] {
  return Array.from({ length: n }, (_, k) => ({
    ...dateFrom(first, k),
    load: Array.from({ length: 96 }, (_x, i) => at(k, i)),
    fallbackQuarters: 0,
    badQuarters: 0,
    source: 'quarters' as const,
  }));
}

/** The learner's last step (learner.ts): the weighted mean per day kind. */
function learnFrom(days: DayLoad[]): LearnResult {
  const used = days.filter(
    d => d.load.filter(x => x !== null && x <= CFG.houseMaxW).length >= 90
  );
  const ms = (d: string): number => Date.parse(`${d}T12:00:00Z`);
  const newest = used.length ? ms(used[used.length - 1]!.date) : 0;
  const sum = { werkdag: Array(96).fill(0), weekend: Array(96).fill(0) };
  const ws = { werkdag: Array(96).fill(0), weekend: Array(96).fill(0) };
  const n = { werkdag: 0, weekend: 0 };
  for (const d of used) {
    const k = dayKind(d, AMS);
    const w = Math.pow(
      0.5,
      Math.round((newest - ms(d.date)) / 86400000) / CFG.halfLifeDays
    );
    n[k]++;
    d.load.forEach((x, i) => {
      if (x !== null && x <= CFG.houseMaxW) {
        sum[k][i] += w * x;
        ws[k][i] += w;
      }
    });
  }
  const fin = (k: 'werkdag' | 'weekend'): Array<number | null> =>
    sum[k].map((s: number, i: number) =>
      ws[k][i] ? Math.round(s / ws[k][i]) : null
    );
  return {
    profile: { werkdag: fin('werkdag'), weekend: fin('weekend') },
    days,
    used: used.map(d => d.date),
    skipped: [],
    n,
    short: [],
  };
}

const total = (p: ReadonlyArray<number | null>): number =>
  p.reduce((s: number, x) => s + (x ?? 0), 0);

/** Start (s) of quarter `slot` of day `k` from `first`, in winter time. */
const tsOf = (k: number, slot: number, first = '2026-11-09'): number =>
  Date.parse(`${dateFrom(first, k).date}T00:00:00+01:00`) / 1000 + slot * 900;

/** A house with a daily shape, noise, and a kettle at random moments. */
function noisyDays(n: number, seed: number, spikes = 4): DayLoad[] {
  const rnd = seeded(seed);
  const days = makeDays(n, (_k, i) =>
    Math.round(250 + 150 * Math.sin((i / 96) * 2 * Math.PI) + 80 * rnd())
  );
  for (const d of days) {
    for (let s = 0; s < spikes; s++) {
      const i = 24 + Math.floor(rnd() * 64);
      d.load[i] = d.load[i]! + 1500 + Math.round(rnd() * 500);
    }
  }
  return days;
}

describe('the calm consumption profile (0.5.6, profile-calm)', () => {
  it('off: the learner’s own profile object, nothing else', () => {
    const learn = learnFrom(noisyDays(28, 1));
    const r = calmProfile(learn, [], AMS, CFG, { cap: false, runs: false });
    expect(r.profile).toBe(learn.profile);
    expect(r.runLayer).toBeNull();
    expect(r.info.cap).toEqual({
      on: false,
      why: 'off',
      kwhPerDay: 0,
      gainPct: null,
      testDays: 0,
    });
    expect(r.info.runs).toMatchObject({ on: false, why: 'off', ids: [] });
  });

  it('under 14 used days: the same object, and it says so', () => {
    const learn = learnFrom(noisyDays(13, 2));
    const r = calmProfile(learn, [], AMS, CFG, BOTH);
    expect(r.profile).toBe(learn.profile);
    expect(r.runLayer).toBeNull();
    expect(r.info.cap).toMatchObject({ on: false, why: 'few_days' });
    expect(r.info.runs).toMatchObject({ on: false, why: 'no_plug', n: 0 });
    // No day at all.
    const none = learnFrom([]);
    expect(calmProfile(none, [], AMS, CFG, BOTH).profile).toBe(none.profile);
  });

  it('a day kind with under 5 values per quarter keeps the learner’s array', () => {
    // 15 days from a Monday: 11 working days, 4 weekend days.
    const learn = learnFrom(noisyDays(15, 3));
    expect(learn.n).toEqual({ werkdag: 11, weekend: 4 });
    const r = calmProfile(learn, [], AMS, CFG, BOTH, true);
    expect(r.info.cap.on).toBe(true);
    expect(r.profile.weekend).toBe(learn.profile.weekend);
    expect(r.profile.werkdag).not.toBe(learn.profile.werkdag);
  });

  it('keeps the energy of each day kind (within rounding), seeded days', () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      const learn = learnFrom(noisyDays(28, seed));
      const r = calmProfile(learn, [], AMS, CFG, BOTH);
      expect(r.info.cap).toMatchObject({ on: true, why: 'ok', testDays: 21 });
      expect(r.info.cap.gainPct).toBeGreaterThanOrEqual(2);
      expect(r.info.cap.kwhPerDay).toBeGreaterThan(1);
      for (const k of ['werkdag', 'weekend'] as const) {
        expect(
          Math.abs(total(r.profile[k]) - total(learn.profile[k]))
        ).toBeLessThanOrEqual(48);
        expect(r.profile[k].every(x => x !== null && x >= 0)).toBe(true);
      }
      // Calmer: the highest quarter is lower than the learner's.
      expect(Math.max(...(r.profile.werkdag as number[]))).toBeLessThan(
        Math.max(...(learn.profile.werkdag as number[]))
      );
    }
  });

  it('one 2 kW quarter in flat days: that quarter near the usual value, the sum equal', () => {
    const rnd = seeded(5);
    const days = makeDays(21, () => 300 + Math.round(40 * rnd()));
    // Friday of the third week, 10:00.
    days[18]!.load[40] = 2300;
    const learn = learnFrom(days);
    expect(learn.profile.werkdag[40]).toBeGreaterThan(450);
    const r = calmProfile(learn, [], AMS, CFG, BOTH, true);
    expect(r.info.cap.on).toBe(true);
    // The cap is the usual value + 3 × the spread (at least 15 %).
    expect(r.profile.werkdag[40]).toBeLessThan(380);
    expect(r.profile.werkdag[40]).toBeLessThan(learn.profile.werkdag[40]! - 80);
    expect(r.profile.werkdag[40]).toBeGreaterThan(300);
    // Given back over two hours each side, and nowhere else.
    expect(r.profile.werkdag[32]).toBeGreaterThan(learn.profile.werkdag[32]!);
    expect(r.profile.werkdag[48]).toBeGreaterThan(learn.profile.werkdag[48]!);
    expect(r.profile.werkdag[31]).toBe(learn.profile.werkdag[31]);
    expect(r.profile.werkdag[49]).toBe(learn.profile.werkdag[49]);
    expect(
      Math.abs(total(r.profile.werkdag) - total(learn.profile.werkdag))
    ).toBeLessThanOrEqual(48);
    expect(r.profile.weekend).toBe(learn.profile.weekend);
  });

  it('a quarter without any value stays without one, and gets no energy', () => {
    const rnd = seeded(6);
    const days = makeDays(21, (_k, i) =>
      i === 41 ? null : 300 + Math.round(40 * rnd())
    );
    days[18]!.load[40] = 2300;
    const learn = learnFrom(days);
    const r = calmProfile(learn, [], AMS, CFG, BOTH, true);
    expect(r.profile.werkdag[41]).toBeNull();
    expect(
      Math.abs(total(r.profile.werkdag) - total(learn.profile.werkdag))
    ).toBeLessThanOrEqual(48);
  });
});

describe('the self-check on the user’s own days (walkForwardGain)', () => {
  it('needs earlier days: nothing to predict under 8 days', () => {
    expect(walkForwardGain(noisyDays(7, 1), AMS, CFG)).toBeNull();
    expect(walkForwardGain(noisyDays(8, 1), AMS, CFG)!.testDays).toBe(1);
    expect(walkForwardGain(noisyDays(28, 1), AMS, CFG)!.testDays).toBe(21);
  });

  it('a house without outliers: no gain, the plain mean stays', () => {
    const rnd = seeded(8);
    const days = makeDays(28, (_k, i) =>
      Math.round(300 + 100 * Math.sin((i / 96) * 2 * Math.PI) + 60 * rnd())
    );
    const learn = learnFrom(days);
    const check = walkForwardGain(days, AMS, CFG)!;
    expect(Math.abs(check.gainPct)).toBeLessThan(CALM.ON_GAIN);
    const r = calmProfile(learn, [], AMS, CFG, BOTH);
    expect(r.info.cap).toMatchObject({ on: false, why: 'no_gain' });
    expect(r.info.cap.testDays).toBe(21);
    expect(r.profile).toBe(learn.profile);
  });

  it('hysteresis: on from 2 %, and then on until the gain turns negative', () => {
    // Find, among seeded houses with few outliers, one with a small gain.
    let small: DayLoad[] | null = null;
    for (let seed = 1; seed < 400 && !small; seed++) {
      const rnd = seeded(seed);
      const days = makeDays(28, (_k, i) =>
        Math.round(300 + 100 * Math.sin((i / 96) * 2 * Math.PI) + 60 * rnd())
      );
      if (seed % 2 === 0) days[20]!.load[30] = 900;
      const g = walkForwardGain(days, AMS, CFG)!.gainPct;
      if (g > 0.0005 && g < 0.015) small ??= days;
    }
    expect(small).not.toBeNull();
    // A new habit (1.5 kW at 07:30–08:30 from day 18 on): the plain mean
    // learns it, the cap keeps cutting it off: the cap makes it worse.
    const rnd = seeded(9);
    const negative = makeDays(28, (k, i) =>
      k >= 18 && i >= 30 && i < 34 ? 1800 : 300 + Math.round(60 * rnd())
    );
    expect(walkForwardGain(negative, AMS, CFG)!.gainPct).toBeLessThan(0);
    const a = learnFrom(small!);
    expect(calmProfile(a, [], AMS, CFG, BOTH).info.cap).toMatchObject({
      on: false,
      why: 'no_gain',
    });
    expect(calmProfile(a, [], AMS, CFG, BOTH, false).info.cap.on).toBe(false);
    expect(calmProfile(a, [], AMS, CFG, BOTH, true).info.cap).toMatchObject({
      on: true,
      why: 'ok',
    });
    const b = learnFrom(negative);
    const off = calmProfile(b, [], AMS, CFG, BOTH, true);
    expect(off.info.cap).toMatchObject({ on: false, why: 'no_gain' });
    expect(off.info.cap.gainPct).toBeLessThan(0);
    expect(off.profile).toBe(b.profile);
  });

  it('on a seeded house with a kettle: closer per quarter, the day energy the same', () => {
    const days = noisyDays(34, 11);
    const all = walkForwardGain(days, AMS, CFG)!;
    expect(all.testDays).toBe(27);
    expect(all.calmW).toBeLessThan(all.plainW);
    expect(all.gainPct).toBeGreaterThan(0.02);
    expect(Math.abs(all.calmDayKwh - all.plainDayKwh)).toBeLessThan(0.01);
    const learn = learnFrom(days.slice(-28));
    const r = calmProfile(learn, [], AMS, CFG, BOTH);
    expect(r.info.cap).toMatchObject({ on: true, why: 'ok', testDays: 21 });
    expect(r.info.cap.kwhPerDay).toBeGreaterThan(0.3);
  });

  // Measured days of a real house are private: they are not in the repo.
  // With the file in place (see .gitignore) this test runs, else it is
  // skipped; the seeded test above always runs.
  const REAL_DAYS =
    process.env.EMS_PROFILE_DAYS ??
    join(
      __dirname,
      '..',
      '..',
      'test',
      'fixtures',
      'private',
      'profile-days.json'
    );
  it.skipIf(!existsSync(REAL_DAYS))(
    'on the 34 real days: closer per quarter, the day energy the same',
    () => {
      const fixture = JSON.parse(readFileSync(REAL_DAYS, 'utf8')) as {
        days: Array<{ date: string; wd: string; load: Array<number | null> }>;
      };
      const days: DayLoad[] = fixture.days
        .filter(d => d.load.filter(x => x !== null).length >= 90)
        .map(d => ({
          ...d,
          fallbackQuarters: 0,
          badQuarters: 0,
          source: 'quarters' as const,
        }));
      expect(days.length).toBe(34);
      const all = walkForwardGain(days, AMS, CFG)!;
      expect(all.testDays).toBe(27);
      expect(all.calmW).toBeLessThan(all.plainW);
      expect(all.gainPct).toBeGreaterThan(0.02);
      expect(Math.abs(all.calmDayKwh - all.plainDayKwh)).toBeLessThan(0.01);
      // As the app sees it: the last 28 days.
      const learn = learnFrom(days.slice(-28));
      const r = calmProfile(learn, [], AMS, CFG, BOTH);
      expect(r.info.cap).toMatchObject({ on: true, why: 'ok', testDays: 21 });
      expect(r.info.cap.kwhPerDay).toBeGreaterThan(0.3);
      expect(r.info.cap.kwhPerDay).toBeLessThan(1.5);
      for (const k of ['werkdag', 'weekend'] as const) {
        expect(
          Math.abs(total(r.profile[k]) - total(learn.profile[k]))
        ).toBeLessThanOrEqual(48);
      }
    }
  );
});

/** A run of `quarters` at `w` W from quarter `slot` of day `k`. */
const runAt = (k: number, slot: number, w: number, quarters = 4): Run => ({
  start: tsOf(k, slot),
  quarters,
  kwh: (w * quarters) / 4000,
  peakW: w,
  shape: Array<number>(quarters).fill(w / 4000),
  open: false,
});

describe('runs out of the mean (0.5.6)', () => {
  // 16 flat days of 300 W; a washing machine of 2.3 kW for an hour at 10:00
  // on three working days (days 1, 8 and 15: Tuesdays).
  const WASH = [1, 8, 15];
  const flatDays = (): DayLoad[] => {
    const days = makeDays(16, () => 300);
    for (const k of WASH) for (let i = 40; i < 44; i++) days[k]!.load[i] = 2600;
    return days;
  };
  const washRuns = runQuarters(
    new Map([['wash', WASH.map(k => runAt(k, 40, 2300))]])
  );
  const RUNS_ONLY = { cap: false, runs: true };

  it('the base is the house without the run, the layer holds its energy', () => {
    const learn = learnFrom(flatDays());
    const r = calmProfile(learn, washRuns, AMS, CFG, RUNS_ONLY);
    expect(r.info.runs).toMatchObject({
      on: true,
      why: 'ok',
      ids: ['wash'],
      n: 3,
      skipped: 0,
    });
    // 3 runs of 2.3 kWh in 16 days, the newest days weighing more.
    expect(r.info.runs.kwhPerDay).toBeGreaterThanOrEqual(0.4);
    expect(r.info.runs.kwhPerDay).toBeLessThanOrEqual(0.6);
    const layer = r.runLayer!;
    // Profile = the flat base + the layer, everywhere.
    r.profile.werkdag.forEach((x, i) => {
      expect(Math.abs(x! - 300 - layer.werkdag[i]!)).toBeLessThanOrEqual(1);
    });
    // The layer holds what the learner had above the base, spread out.
    expect(
      Math.abs(total(layer.werkdag) - (total(learn.profile.werkdag) - 96 * 300))
    ).toBeLessThanOrEqual(48);
    expect(Math.max(...(layer.werkdag as number[]))).toBeLessThan(
      (learn.profile.werkdag[40]! - 300) / 2
    );
    expect(layer.werkdag[31]).toBe(0);
    expect(layer.werkdag[52]).toBe(0);
    // No run at the weekend: the learner's array, an empty layer.
    expect(r.profile.weekend).toBe(learn.profile.weekend);
    expect(total(layer.weekend)).toBe(0);
    expect(
      Math.abs(total(r.profile.werkdag) - total(learn.profile.werkdag))
    ).toBeLessThanOrEqual(48);
  });

  it('too few runs, or no plug: the learner’s profile', () => {
    const learn = learnFrom(flatDays());
    const two = runQuarters(
      new Map([['wash', WASH.slice(0, 2).map(k => runAt(k, 40, 2300))]])
    );
    const few = calmProfile(learn, two, AMS, CFG, RUNS_ONLY);
    expect(few.profile).toBe(learn.profile);
    expect(few.runLayer).toBeNull();
    expect(few.info.runs).toMatchObject({ on: false, why: 'few_runs', n: 2 });
    const none = calmProfile(learn, [], AMS, CFG, RUNS_ONLY);
    expect(none.info.runs).toMatchObject({ on: false, why: 'no_plug', n: 0 });
    const idle = calmProfile(learn, [], AMS, CFG, { ...RUNS_ONLY, plugs: 1 });
    expect(idle.info.runs).toMatchObject({ on: false, why: 'few_runs', n: 0 });
    expect(idle.profile).toBe(learn.profile);
    // Runs on days the learner did not use do not count.
    const old = runQuarters(
      new Map([['wash', [-3, -2, -1].map(k => runAt(k, 40, 2300))]])
    );
    expect(calmProfile(learn, old, AMS, CFG, RUNS_ONLY).info.runs.why).toBe(
      'no_plug'
    );
  });

  it('a plug above the house + 100 W hung: skipped and counted, never subtracted', () => {
    const days = flatDays();
    const learn = learnFrom(days);
    // Day 12: the plug reports 2 409 W for 3.5 hours while the house uses
    // 300 W (the group tripped, the plug kept its last value).
    const frozen = runAt(12, 16, 2409, 14);
    const runs = runQuarters(
      new Map([['wash', [...WASH.map(k => runAt(k, 40, 2300)), frozen]]])
    );
    const r = calmProfile(learn, runs, AMS, CFG, RUNS_ONLY);
    expect(r.info.runs).toMatchObject({ on: true, skipped: 14, n: 4 });
    for (const k of ['werkdag', 'weekend'] as const) {
      expect(r.profile[k].every(x => x !== null && x >= 0)).toBe(true);
      expect(r.runLayer![k].every(x => x !== null && x >= 0)).toBe(true);
    }
    // 04:00–07:30 stays the 300 W of the other days: nothing taken off.
    for (let i = 16; i < 30; i++) expect(r.profile.werkdag[i]).toBe(300);
    // The same as without the hanging plug.
    const clean = calmProfile(learn, washRuns, AMS, CFG, RUNS_ONLY);
    expect(r.profile).toEqual(clean.profile);
    // Just inside the tolerance it is a run: the base goes to 0, not below.
    const near = runQuarters(
      new Map([
        ['wash', [...WASH.map(k => runAt(k, 40, 2300)), runAt(12, 16, 390)]],
      ])
    );
    const n = calmProfile(learn, near, AMS, CFG, RUNS_ONLY);
    expect(n.info.runs.skipped).toBe(0);
    expect(n.profile.werkdag.every(x => x !== null && x >= 0)).toBe(true);
    expect(
      Math.abs(total(n.profile.werkdag) - total(learn.profile.werkdag))
    ).toBeLessThanOrEqual(48);
  });

  it('a plug that hung in the same quarters on every day of a kind: the learner’s value stays', () => {
    // 9 days, 2 of them weekend (days 5 and 6); the house uses 300 W.
    const days = makeDays(9, () => 300);
    const quarters: RunQuarter[] = [];
    for (const k of [0, 1, 2]) {
      days[k]!.load[40] = 2300;
      quarters.push({ id: 'wash', ts: tsOf(k, 40), w: 2000 });
    }
    // On both weekend days the plug hangs at 2 189 W in quarters 20 to 30.
    for (const k of [5, 6]) {
      for (let q = 20; q <= 30; q++) {
        quarters.push({
          id: 'wash',
          ts: tsOf(k, q),
          w: 2189,
          run: tsOf(k, 20),
        });
      }
    }
    const learn = learnFrom(days);
    expect(learn.n).toEqual({ werkdag: 7, weekend: 2 });
    const r = calmProfile(learn, quarters, AMS, CFG, RUNS_ONLY);
    expect(r.info.runs).toMatchObject({ on: true, skipped: 22 });
    // Nothing could be learned there: no gap, the learner's own value.
    expect(r.profile.weekend).toEqual(learn.profile.weekend);
    expect(total(r.profile.weekend)).toBe(96 * 300);
    // And no run layer in those quarters (0, not a gap).
    for (let q = 20; q <= 30; q++) expect(r.runLayer!.weekend[q]).toBe(0);
    // A quarter the learner has no value for stays without one.
    for (const d of days) d.load[50] = null;
    const gap = learnFrom(days);
    const g = calmProfile(gap, quarters, AMS, CFG, RUNS_ONLY);
    expect(g.profile.weekend[50]).toBeNull();
    expect(g.runLayer!.weekend[50]).toBeNull();
    expect(g.profile.weekend[25]).toBe(300);
  });

  it('a run seen by two plugs, one behind the other, is taken out once', () => {
    const one = WASH.map(k => runAt(k, 40, 2300));
    // The plug in front reads the same run, 10 W more (its own use).
    const front = WASH.map(k => runAt(k, 40, 2310));
    const byId = new Map([
      ['wash', one],
      ['front', front],
    ]);
    const twice = runQuarters(byId);
    expect(twice.length).toBe(24);
    const once = runQuarters(byId, new Map([['wash', 'front']]));
    expect(once.length).toBe(12);
    expect(once.every(q => q.id === 'front' && q.w === 2310)).toBe(true);
    const learn = learnFrom(flatDays());
    const r = calmProfile(learn, once, AMS, CFG, RUNS_ONLY);
    expect(r.info.runs).toMatchObject({ on: true, n: 3, skipped: 0 });
    // 3 runs of 2.3 kWh in 16 days, the newest days weighing more.
    expect(r.info.runs.kwhPerDay).toBeGreaterThanOrEqual(0.4);
    expect(r.info.runs.kwhPerDay).toBeLessThanOrEqual(0.6);
    // Added up they would read 4.6 kW in a house of 2.6 kW: a hanging plug.
    const sum = calmProfile(learn, twice, AMS, CFG, RUNS_ONLY);
    expect(sum.info.runs.skipped).toBe(12);
    // The plug behind reading more than the one in front (it lags): the
    // higher of the two, still once.
    const lag = runQuarters(
      new Map([
        ['wash', [runAt(1, 40, 2300)]],
        ['front', [runAt(1, 40, 500)]],
      ]),
      new Map([['wash', 'front']])
    );
    expect(lag.map(q => [q.id, q.w])).toEqual(Array(4).fill(['wash', 2300]));
  });

  it('runQuarters: per quarter of the run, the pauses left out', () => {
    const run: Run = {
      start: tsOf(1, 40),
      quarters: 4,
      kwh: 0.7,
      peakW: 2000,
      shape: [0.5, 0, 0.05, 0.15],
      open: false,
    };
    const qs: RunQuarter[] = runQuarters(new Map([['dw', [run]]]));
    expect(qs).toEqual([
      { id: 'dw', ts: run.start, w: 2000, run: run.start },
      { id: 'dw', ts: run.start + 1800, w: 200, run: run.start },
      { id: 'dw', ts: run.start + 2700, w: 600, run: run.start },
    ]);
    expect(runQuarters(new Map())).toEqual([]);
    expect(runQuarters(new Map([['dw', []]]))).toEqual([]);
  });

  it('with outliers and runs together the energy still stays', () => {
    const days = noisyDays(28, 21, 3);
    const runs: Run[] = [];
    for (const k of [2, 5, 9, 12, 16, 19, 23, 26]) {
      for (let i = 56; i < 60; i++) days[k]!.load[i] = days[k]!.load[i]! + 2000;
      runs.push(runAt(k, 56, 2000));
    }
    const learn = learnFrom(days);
    const r = calmProfile(
      learn,
      runQuarters(new Map([['dw', runs]])),
      AMS,
      CFG,
      BOTH
    );
    expect(r.info.cap.on).toBe(true);
    expect(r.info.runs).toMatchObject({ on: true, n: 8, skipped: 0 });
    for (const k of ['werkdag', 'weekend'] as const) {
      expect(
        Math.abs(total(r.profile[k]) - total(learn.profile[k]))
      ).toBeLessThanOrEqual(48);
    }
  });
});

describe('Not at home and the calm profile (0.5.6)', () => {
  // 28 days from Monday 09-11-2026: at home 600 W, the last 7 days away at
  // 120 W. A washing machine of 1 kW for an hour at 10:00 on three working
  // days at home (days 3, 9 and 15).
  const WASH = [3, 9, 15];
  const trip = (): DayLoad[] =>
    makeDays(28, (k, i) =>
      k >= 21 ? 120 : WASH.includes(k) && i >= 40 && i < 44 ? 1600 : 600
    );
  const gone = (days: DayLoad[]) => {
    const from = days[21]!.date;
    return (date: string): boolean => date >= from;
  };
  /** The learner with those quarters left out: the days at home only. */
  const learnAway = (days: DayLoad[]): LearnResult => ({
    ...learnFrom(days),
    profile: learnFrom(days.slice(0, 21)).profile,
  });
  const washRuns = runQuarters(
    new Map([['wash', WASH.map(k => runAt(k, 40, 1000))]])
  );

  it('away quarters do not come back in through the runs part', () => {
    const days = trip();
    const learn = learnAway(days);
    expect(learn.profile.werkdag[0]).toBe(600);
    // Without the away function the week away pulls the working days down.
    const blind = calmProfile(learn, washRuns, AMS, CFG, BOTH);
    expect(blind.info.runs).toMatchObject({ on: true, n: 3 });
    expect(blind.profile.werkdag[0]!).toBeLessThan(400);
    // With it: the learner's level, and the run as a calm layer on top.
    const r = calmProfile(learn, washRuns, AMS, CFG, {
      ...BOTH,
      away: gone(days),
    });
    expect(r.info.runs).toMatchObject({ on: true, n: 3, skipped: 0 });
    const layer = r.runLayer!;
    r.profile.werkdag.forEach((x, i) => {
      expect(Math.abs(x! - 600 - layer.werkdag[i]!)).toBeLessThanOrEqual(1);
    });
    expect(r.profile.werkdag[0]).toBe(600);
    expect(r.profile.werkdag[60]).toBe(600);
    expect(
      Math.abs(total(r.profile.werkdag) - total(learn.profile.werkdag))
    ).toBeLessThanOrEqual(48);
    // No run at the weekend: the learner's own array.
    expect(r.profile.weekend).toBe(learn.profile.weekend);
  });

  it('the outlier part and its self-check see the days at home only', () => {
    // A house with a kettle; the last 7 of 28 days away at a flat 120 W.
    const days = noisyDays(28, 5).map((d, k) =>
      k >= 21 ? { ...d, load: d.load.map(() => 120) } : d
    );
    const home = learnFrom(days.slice(0, 21));
    const want = calmProfile(home, [], AMS, CFG, BOTH);
    expect(want.info.cap).toMatchObject({ on: true, why: 'ok' });
    const learn: LearnResult = { ...learnFrom(days), profile: home.profile };
    const from = days[21]!.date;
    const r = calmProfile(learn, [], AMS, CFG, {
      ...BOTH,
      away: date => date >= from,
    });
    // As if the week away was never recorded.
    expect(r.info).toEqual(want.info);
    expect(r.profile).toEqual(want.profile);
    // Blind to it, the empty week is in the profile again.
    const blind = calmProfile(learn, [], AMS, CFG, BOTH);
    expect(blind.profile).not.toEqual(want.profile);
  });

  it('a quarter with fewer than 2 days at home counts all days, as the learner', () => {
    const days = trip();
    const all = learnFrom(days);
    // Away on every day: the learner fell back on all days everywhere.
    const r = calmProfile(all, washRuns, AMS, CFG, {
      ...BOTH,
      away: () => true,
    });
    expect(r).toEqual(calmProfile(all, washRuns, AMS, CFG, BOTH));
    // One working day at home is not enough for the working days; the
    // weekend (4 days at home in each quarter) leaves its away days out.
    const one = days[0]!.date;
    const sat = days[26]!.date;
    const mixed = calmProfile(all, washRuns, AMS, CFG, {
      ...BOTH,
      away: date => date !== one && date >= sat,
    });
    expect(mixed.profile.werkdag).toEqual(r.profile.werkdag);
    expect(mixed.profile.weekend[0]).toBe(all.profile.weekend[0]);
    const strict = calmProfile(all, washRuns, AMS, CFG, {
      ...BOTH,
      away: date => date >= sat,
    });
    expect(strict.profile.weekend).toBe(all.profile.weekend);
  });

  it('tuneProfile hands the away function on, only with the switch on', () => {
    const days = trip();
    const learn = learnAway(days);
    const learned = new Map([
      ['wash', { runs: WASH.map(k => runAt(k, 40, 1000)) }],
    ]);
    const o = { timeZone: AMS, config: CFG, away: gone(days) };
    const on = tuneProfile(learn, learned, { ...o, smart: true });
    expect(on.profile.werkdag[0]).toBe(600);
    expect(on.runLayer).not.toBeNull();
    expect(tuneProfile(learn, learned, { ...o, smart: false }).profile).toBe(
      learn.profile
    );
  });
});

describe('a run in progress against the run layer (lessLayer)', () => {
  const flat = (w: number | null): Array<number | null> =>
    Array<number | null>(96).fill(w);
  // Monday 16-11-2026 10:00 local.
  const T0 = Date.parse('2026-11-16T10:00:00+01:00');

  it('takes the layer off, never below 0, and keeps an empty list empty', () => {
    const layer = { werkdag: flat(120), weekend: flat(40) };
    expect(lessLayer([], layer, T0, AMS)).toEqual([]);
    expect(lessLayer([0, 2000, 100, 120, 121], layer, T0, AMS)).toEqual([
      0, 1880, 0, 0, 1,
    ]);
    expect(
      lessLayer([500], { werkdag: flat(null), weekend: flat(null) }, T0, AMS)
    ).toEqual([500]);
    expect(
      lessLayer([500], { werkdag: flat(-5), weekend: flat(0) }, T0, AMS)
    ).toEqual([500]);
  });

  it('the plan uses the higher of layer and run, never their sum', () => {
    const rnd = seeded(31);
    const layerDay = Array.from({ length: 96 }, () => Math.round(300 * rnd()));
    const layer = { werkdag: layerDay, weekend: layerDay };
    const extra = Array.from({ length: 192 }, () =>
      rnd() < 0.5 ? 0 : Math.round(2500 * rnd())
    );
    const less = lessLayer(extra, layer, T0, AMS);
    less.forEach((x, i) => {
      const lay = layerDay[localTime(T0 + i * 900_000, AMS).slot]!;
      expect(x).toBeGreaterThanOrEqual(0);
      // layer (in the profile) + what is left of the run:
      expect(lay + x).toBe(extra[i]! > 0 ? Math.max(lay, extra[i]!) : lay);
    });
  });

  it('nobody home in a quarter: the away load has no layer, the run stays whole', () => {
    const layer = { werkdag: flat(300), weekend: flat(300) };
    const run = [2000, 2000, 2000, 2000, 2000];
    // Away load 150 W, at home, and values the planner does not take.
    expect(
      lessLayer(run, layer, T0, AMS, undefined, [150, null, 0, NaN, -1])
    ).toEqual([2000, 1700, 2000, 1700, 1700]);
    expect(lessLayer(run, layer, T0, AMS, undefined, null)).toEqual(
      lessLayer(run, layer, T0, AMS)
    );
    expect(lessLayer(run, layer, T0, AMS, undefined, [])).toEqual(
      Array(5).fill(1700)
    );
  });

  it('follows the day kind, with the holidays the plan gets', () => {
    const layer = { werkdag: flat(100), weekend: flat(300) };
    // Saturday 21-11 and Monday 16-11.
    const sat = Date.parse('2026-11-21T10:00:00+01:00');
    expect(lessLayer([1000], layer, sat, AMS)).toEqual([700]);
    expect(lessLayer([1000], layer, T0, AMS)).toEqual([900]);
    expect(lessLayer([1000], layer, T0, AMS, new Set(['2026-11-16']))).toEqual([
      700,
    ]);
  });
});

describe('what the shadow run calls (tuneProfile)', () => {
  // A kettle at random moments, and a washing machine at 10:00 on 8 of 20
  // days: a use that comes back at the same time is no outlier.
  const WASH = [2, 4, 6, 9, 11, 13, 16, 18];
  const house = (): DayLoad[] => {
    const days = noisyDays(20, 41, 3);
    for (const k of WASH) {
      for (let i = 40; i < 44; i++) days[k]!.load[i] = days[k]!.load[i]! + 2000;
    }
    return days;
  };
  const learned = new Map([
    ['wash', { runs: WASH.map(k => runAt(k, 40, 2000)) }],
    ['tv', {}],
  ]);
  const o = { timeZone: AMS, config: CFG };

  it('switch off: the learner’s own profile, whatever the plugs learned', () => {
    const learn = learnFrom(house());
    const r = tuneProfile(learn, learned, { ...o, smart: false });
    expect(r.profile).toBe(learn.profile);
    expect(r.runLayer).toBeNull();
    expect(r.info.cap.why).toBe('off');
    expect(r.info.runs.why).toBe('off');
    expect(CALM_META).toBe('profileCalm');
  });

  it('the outlier check runs on the house without the runs that are apart', () => {
    const days = house();
    const learn = learnFrom(days);
    // With the washes in, cutting off 10:00 makes the forecast worse.
    expect(walkForwardGain(days, AMS, CFG)!.gainPct).toBeLessThan(0);
    const blind = tuneProfile(learn, null, { ...o, smart: true, plugs: 1 });
    expect(blind.info.cap).toMatchObject({ on: false, why: 'no_gain' });
    expect(blind.info.runs).toMatchObject({ on: false, why: 'few_runs' });
    expect(blind.profile).toBe(learn.profile);
    // With the plug: the washes apart, and the kettle smoothed.
    const r = tuneProfile(learn, learned, { ...o, smart: true, plugs: 1 });
    expect(r.info.runs).toMatchObject({ on: true, ids: ['wash'], n: 8 });
    expect(r.info.cap).toMatchObject({ on: true, why: 'ok', testDays: 13 });
    for (const k of ['werkdag', 'weekend'] as const) {
      expect(
        Math.abs(total(r.profile[k]) - total(learn.profile[k]))
      ).toBeLessThanOrEqual(48);
    }
  });
});
