import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addsUp,
  dayContext,
  evalContext,
  evalDay,
  FIXTURE_2,
  madeUpDay,
} from '../../test/report-rows';
import { AMS, reportWorld } from '../../test/report-world';
import { FileStorage } from '../db/file-storage';
import { localDateStart } from '../db/time';
import type { ContextRow, Storage } from '../db/types';
import { dayMoments } from '../ems/day-moments';
import { evaluateDay, type QuarterData } from '../ems/evaluate';
import { EVAL_DAYS } from '../ems/shadow';
import { addDays } from '../roles/battery-periods';
import { REPORT_META, type ReportDay } from './day';
import type { ReportData } from './period';
import { OneAtATime, reportAnswer, type ReportAsk } from './read';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 07:00 local on a date. */
const at = (date: string): number =>
  (localDateStart(date, AMS)! + 7 * 3600) * 1000;
const ask = (today: string, over: Partial<ReportAsk> = {}): ReportAsk => ({
  nowMs: at(today),
  timeZone: AMS,
  app: '0.6.2',
  weekStart: 1,
  capKwh: 7.2,
  gridKey: 'p1/measure_power',
  ...over,
});
const dates = (from: string, n: number): string[] =>
  Array.from({ length: n }, (_, k) => addDays(from, k));
const empty = (): Storage => reportWorld().s;

async function data(
  s: Storage,
  kind: string,
  key: string,
  today: string
): Promise<ReportData> {
  const a = await reportAnswer(s, kind, key, ask(today));
  if (!a.ok || !('data' in a)) throw new Error(JSON.stringify(a));
  addsUp(a.data);
  return a.data;
}

/** Only these may be used: nothing per quarter, minute or raw. */
const ALLOWED = ['kind', 'getMeta', 'listSignals', 'readContextFor'];

/** A storage that keeps what was asked of it. */
function watched(s: Storage) {
  const used = new Set<string>();
  const slices: Array<{
    rows: number;
    bytes: number;
    fromS: number;
    toS: number;
  }> = [];
  const spy = new Proxy(s, {
    get(target, name: string) {
      used.add(name);
      const v = Reflect.get(target, name) as unknown;
      if (typeof v !== 'function') return v;
      return (...args: unknown[]): unknown => {
        const out = (v as (...a: unknown[]) => unknown).apply(target, args);
        if (name === 'readContextFor') {
          const rows = out as ContextRow[];
          slices.push({
            fromS: args[1] as number,
            toS: args[2] as number,
            rows: rows.length,
            bytes: rows.reduce((t, r) => t + (r.value?.length ?? 0), 0),
          });
        }
        return out;
      };
    },
  });
  return { spy, used, slices };
}

describe('the report from the database', () => {
  it('fixture 2, with the newest evaluation of each day', async () => {
    const s = empty();
    s.writeContext(FIXTURE_2.map(dayContext));
    s.writeContext([
      evalContext(evalDay('2026-12-10', 9, 1)),
      evalContext(evalDay('2026-12-11', 3.4, 3.3)),
      evalContext(evalDay('2026-12-10', 1.8, 2.6), 3),
      { ...dayContext(FIXTURE_2[0]!), value: '{broken' },
      { ...evalContext(evalDay('2026-12-10', 1, 1), 4), value: '{broken' },
      { ...evalContext(evalDay('2026-12-10', 1, 1), 4), value: null },
    ]);
    const d = await data(s, 'week', '2026-W50', '2026-12-14');
    expect(d).toMatchObject({
      v: 1,
      kind: 'week',
      key: '2026-W50',
      partial: false,
      app: '0.6.2',
      madeAt: at('2026-12-14'),
      tot: { houseKwh: 28.3, netEur: 5.99, ownPct: 21 },
      cost: { none: 5.9, measured: 5.2, better: 1, worse: 1, days: 2 },
      prev: null,
      lastYear: null,
    });
  });

  it('the evaluation of the last day, worked out 14 days later', async () => {
    // As late as `evaluateDays` can be.
    expect(EVAL_DAYS).toBe(14);
    const s = empty();
    s.writeContext([
      dayContext(madeUpDay('2026-11-30', 1)),
      evalContext(evalDay('2026-11-30', 1, 2), 14),
      // Of the next month, in the same stretch of rows.
      evalContext(evalDay('2026-12-01', 5, 5), 1),
    ]);
    const d = await data(s, 'month', '2026-11', '2026-12-20');
    expect(d.cost).toMatchObject({ days: 1, measured: 1, none: 2 });
    const week = await data(s, 'week', '2026-W49', '2026-12-20');
    // Both days, each from the slice of its own month.
    expect(week.cost).toMatchObject({ days: 2, measured: 6 });
  });

  it('a week over the turn of the year', async () => {
    const s = empty();
    s.writeContext(
      dates('2026-12-28', 7).map((d, k) => dayContext(madeUpDay(d, k)))
    );
    const d = await data(s, 'week', '2026-W53', '2027-01-20');
    expect(d.tot.days).toBe(7);
    expect(d.cols.map(c => c.k)).toEqual(dates('2026-12-28', 7));
  });

  it('runs up to yesterday; nothing finished yet is no report', async () => {
    const s = empty();
    s.writeContext(FIXTURE_2.map(dayContext));
    const d = await data(s, 'month', '2026-12', '2026-12-13');
    expect(d).toMatchObject({ last: '2026-12-12', partial: true });
    expect(d.cover.span).toBe(12);
    for (const [kind, key, today] of [
      ['month', '2026-12', '2026-12-01'], // began today
      ['month', '2027-01', '2026-12-13'], // still to come
      ['month', '2026-11', '2026-12-13'], // nothing kept
    ] as const) {
      expect(await reportAnswer(s, kind, key, ask(today))).toEqual({
        ok: false,
        code: 'none',
      });
    }
  });

  it('the names of now', async () => {
    const w = reportWorld();
    const id = w.id('fridge/measure_power');
    w.s.writeContext([
      dayContext({
        ...FIXTURE_2[0]!,
        u: [
          [id, 'old name', 2.4, 0.69],
          [999, 'gone', 0.8, 0.32],
        ],
      }),
    ]);
    const d = await data(w.s, 'week', '2026-W50', '2026-12-14');
    expect(d.dev.map(x => x.name)).toEqual(['fridge', 'gone']);
  });

  it('beside the previous period and last year, when that is fair', async () => {
    const s = empty();
    const whole = (date: string, kwh: number): ReportDay => ({
      ...madeUpDay(date, 0),
      fl: [0, 0, 0, 0, 0, kwh, 0],
      gi: kwh,
      go: 0,
    });
    s.writeContext([
      ...dates('2025-12-01', 31).map(d => dayContext(whole(d, 8))),
      ...dates('2026-11-01', 24).map(d => dayContext(whole(d, 10))),
      ...dates('2026-12-01', 31).map(d => dayContext(whole(d, 12))),
      ...dates('2027-01-01', 2).map(d => dayContext(whole(d, 9))),
    ]);
    const dec = await data(s, 'month', '2026-12', '2027-01-10');
    expect(dec.tot.housePerDay).toBe(12);
    expect(dec.prev).toMatchObject({ housePerDay: 10, fullDays: 24 });
    expect(dec.lastYear).toMatchObject({ housePerDay: 8, houseKwh: 248 });
    // 24 of the 30 days is 80 %; the month before that has nothing.
    const nov = await data(s, 'month', '2026-11', '2027-01-10');
    expect([nov.prev, nov.lastYear]).toEqual([null, null]);
    // Two days are a first impression: nothing beside it.
    expect((await data(s, 'month', '2027-01', '2027-01-03')).prev).toBeNull();
    // A running month against the whole one before.
    expect(
      (await data(s, 'month', '2026-12', '2026-12-05')).prev?.housePerDay
    ).toBe(10);
  });

  it('compares the costs only when both know enough prices', async () => {
    const day = (date: string, eur: number | null): ReportDay => ({
      ...madeUpDay(date, 0),
      fl: [0, 0, 0, 0, 0, 10, 0],
      gi: 10,
      go: 0,
      eur: eur === null ? null : [eur, 0],
      eq: eur === null ? 0 : 96,
    });
    const compared = async (priced: number, own = 31) => {
      const s = empty();
      s.writeContext([
        ...dates('2026-11-01', 30).map((d, k) =>
          dayContext(day(d, k < priced ? 6 : null))
        ),
        ...dates('2026-12-01', 31).map((d, k) =>
          dayContext(day(d, k < own ? 2.5 : null))
        ),
      ]);
      const d = await data(s, 'month', '2026-12', '2027-01-10');
      // The energy is compared either way, and so are its own costs shown.
      expect(d.prev?.housePerDay).toBe(10);
      expect(d.tot.netPerDay).toBe(2.5);
      return d.prev!.netPerDay;
    };
    expect(await compared(1)).toBeNull();
    expect(await compared(23)).toBeNull();
    expect(await compared(24)).toBe(6);
    expect(await compared(30, 2)).toBeNull();
  });

  it('a clock change does not lose or double a day', async () => {
    for (const [month, n] of [
      ['2026-10', 31],
      ['2027-03', 31],
    ] as const) {
      const s = empty();
      s.writeContext(
        dates(`${month}-01`, n).map((d, k) => dayContext(madeUpDay(d, k)))
      );
      const d = await data(s, 'month', month, '2027-06-01');
      expect(d.tot.days).toBe(n);
    }
  });
});

describe('the list', () => {
  it('the periods from the first day kept, and what is still to do', async () => {
    const w = reportWorld();
    w.id('p1/measure_power', localDateStart('2026-11-20', AMS)! + 40_000);
    const list = () =>
      reportAnswer(w.s, 'list', 'all', ask('2026-12-14')) as Promise<{
        months: Array<{ key: string }>;
      }>;
    // Nothing worked out yet: 24 days to go.
    expect(await list()).toEqual({
      ok: true,
      first: null,
      last: null,
      todo: 24,
      off: false,
      weeks: [],
      months: [],
      years: [],
    });
    const meta = (from: string, to: string): void =>
      w.s.setMeta(REPORT_META, JSON.stringify({ v: 1, from, to }));
    meta('2026-11-30', '2026-12-12');
    const l = await list();
    expect(l).toMatchObject({
      first: '2026-11-30',
      last: '2026-12-12',
      todo: 11, // 13 December, and 20 to 29 November
      years: [{ key: '2026', partial: true }],
    });
    expect(l.months.map(m => m.key)).toEqual(['2026-12', '2026-11']);
    meta('2026-11-20', '2026-12-13');
    expect(await list()).toMatchObject({ todo: 0 });
    // Without a grid meter there is nothing to wait for before the first.
    expect(
      await reportAnswer(
        w.s,
        'list',
        'all',
        ask('2026-12-14', { gridKey: null })
      )
    ).toMatchObject({ ok: true, todo: 0 });
    expect(
      await reportAnswer(w.s, 'list', 'all', ask('2026-12-14', { off: true }))
    ).toMatchObject({ ok: true, off: true });
  });
});

it('0.6.3: weeks from Sunday: the list, and a report by its key', async () => {
  const s = empty();
  s.writeContext(
    dates('2026-12-06', 14).map((d, k) => dayContext(madeUpDay(d, k)))
  );
  s.setMeta(
    REPORT_META,
    JSON.stringify({ v: 1, from: '2026-12-06', to: '2026-12-19' })
  );
  const list = (await reportAnswer(
    s,
    'list',
    'all',
    ask('2026-12-20', { weekStart: 0 })
  )) as unknown as { weeks: Array<{ key: string; from: string }> };
  expect(list.weeks.map(w => [w.key, w.from])).toEqual([
    ['2026-S51', '2026-12-13'],
    ['2026-S50', '2026-12-06'],
  ]);
  // The same days whatever the setting is now, beside the week before of
  // the same kind.
  for (const weekStart of [0, 1] as const) {
    const a = await reportAnswer(
      s,
      'week',
      '2026-S51',
      ask('2026-12-20', { weekStart })
    );
    expect(a).toMatchObject({
      ok: true,
      data: { key: '2026-S51', from: '2026-12-13', to: '2026-12-19', ws: 0 },
    });
    const { data: d } = a as { data: ReportData };
    expect(d.cols.map(c => c.k)).toEqual(dates('2026-12-13', 7));
    expect(d.prev!.days).toBe(7);
  }
  expect((await data(s, 'month', '2026-12', '2026-12-20')).ws).toBe(1);
});

describe('0.6.3: whole days, for the period the tab starts with', () => {
  type Listed = Record<
    'weeks' | 'months' | 'years',
    Array<{ key: string; partial: boolean; whole?: number }>
  >;
  // `q` quarters measured per day, the rest of the day missing.
  const keep = (s: Storage, from: string, n: number, q: number): void =>
    s.writeContext(
      dates(from, n).map((d, k) => dayContext({ ...madeUpDay(d, k), q }))
    );
  const listOf = async (s: Storage, today: string): Promise<Listed> => {
    s.setMeta(
      REPORT_META,
      JSON.stringify({ v: 1, from: '2026-10-05', to: addDays(today, -1) })
    );
    return (await reportAnswer(
      s,
      'list',
      'all',
      ask(today)
    )) as unknown as Listed;
  };

  it('a month without one: counted, and then the week before', async () => {
    const s = empty();
    keep(s, '2026-11-28', 3, 60); // November: only pieces of days
    keep(s, '2026-12-01', 15, 60);
    keep(s, '2026-12-16', 5, 96); // Wednesday to Sunday of week 51
    const l = await listOf(s, '2026-12-22');
    expect(l.months.map(m => [m.key, m.whole])).toEqual([
      ['2026-12', undefined],
      ['2026-11', 0],
      ['2026-10', undefined],
    ]);
    expect(l.weeks[1]).toMatchObject({ key: '2026-W51', whole: 5 });
    expect(l.weeks[2]!.whole).toBeUndefined();
  });

  it('a month with enough: the weeks are not read', async () => {
    const s = empty();
    keep(s, '2026-11-01', 30, 96);
    const { spy, slices, used } = watched(s);
    const l = await listOf(spy, '2026-12-22');
    expect(l.months[1]).toMatchObject({ key: '2026-11', whole: 30 });
    expect(l.weeks.every(w => w.whole === undefined)).toBe(true);
    // One small row per day, and nothing else of the database.
    expect(slices.length).toBeLessThanOrEqual(31);
    expect(slices.every(x => x.rows <= 1)).toBe(true);
    expect([...used].filter(x => x !== 'setMeta').sort()).toEqual(
      [...ALLOWED].sort()
    );
  });

  it('files: the same numbers', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-report-'));
    dirs.push(dir);
    const s = new FileStorage(path.join(dir, 'files'));
    keep(s, '2026-11-30', 7, 96); // week 49: one day in November
    keep(s, '2026-12-07', 7, 96);
    const l = await listOf(s, '2026-12-08');
    expect(l.months[1]).toMatchObject({ key: '2026-11', whole: 1 });
    expect(l.weeks[1]).toMatchObject({ key: '2026-W49', whole: 7 });
    s.close();
  });
});

describe('when it cannot', () => {
  it('says why in one word, without the error itself', async () => {
    const s = empty();
    const code = async (
      storage: Storage | null,
      kind: string,
      key: string
    ): Promise<unknown> => reportAnswer(storage, kind, key, ask('2026-12-14'));
    expect(await code(s, 'week', '2027-W53')).toEqual({
      ok: false,
      code: 'bad',
    });
    expect(await code(s, 'list', '2026')).toEqual({ ok: false, code: 'bad' });
    expect(await code(s, 'day', 'all')).toEqual({ ok: false, code: 'bad' });
    expect(await code(null, 'week', '2026-W50')).toEqual({
      ok: false,
      code: 'db',
    });
    s.close();
    const failed = vi.fn();
    expect(
      await reportAnswer(s, 'week', '2026-W50', ask('2026-12-14'), failed)
    ).toEqual({ ok: false, code: 'db' });
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('files: a week and a month work, a year does not', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-report-'));
    dirs.push(dir);
    const s = new FileStorage(path.join(dir, 'files'));
    s.writeContext(FIXTURE_2.map(dayContext));
    s.writeContext([evalContext(evalDay('2026-12-10', 1.8, 2.6))]);
    for (const [kind, key] of [
      ['week', '2026-W50'],
      ['month', '2026-12'],
    ] as const) {
      const d = await data(s, kind, key, '2027-01-14');
      expect(d.tot.houseKwh).toBe(28.3);
      expect(d.cost?.days).toBe(1);
    }
    expect(await reportAnswer(s, 'year', '2026', ask('2027-01-14'))).toEqual({
      ok: false,
      code: 'files',
    });
  });

  it('files: one read per month file, and no other periods beside it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-report-'));
    dirs.push(dir);
    const s = new FileStorage(path.join(dir, 'files'));
    s.writeContext(
      dates('2026-10-01', 61).map(d => dayContext(madeUpDay(d, 0)))
    );
    s.writeContext([
      evalContext(evalDay('2026-11-10', 1, 2)),
      evalContext(evalDay('2026-11-30', 1, 2), 14),
    ]);
    const w = watched(s);
    const d = await data(w.spy, 'month', '2026-11', '2027-01-14');
    expect(d.tot.fullDays).toBe(30);
    expect(d.cost?.days).toBe(2);
    expect(d.prev).toBeNull();
    // November, and December for the last evaluations.
    expect(w.slices).toHaveLength(2);
  });
});

describe('what it costs', () => {
  /** An evaluated day as the app writes it, with its moments. */
  const realEval = (date: string): string => {
    const qs = Array.from({ length: 96 }, (_, k): QuarterData => {
      const batW = k < 24 ? 800 : k > 64 && k < 88 ? -700 : 0;
      return {
        t: localDateStart(date, AMS)! + k * 900,
        houseW: 400 + ((k * 31) % 300),
        roofW: k > 40 && k < 60 ? 900 : 0,
        dcW: k > 44 && k < 52 ? 200 : 0,
        gridKwh: (400 + batW) / 4000,
        price: 0.2 + (k % 24) / 100,
        exportPrice: 0.05,
        cellT: 12.3,
        actual: null,
        app: { kind: 'SELF' },
        batW,
        socEnd: 50,
      };
    });
    const day = evaluateDay(
      date,
      qs,
      50,
      50,
      {
        capKwh: 7.2,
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
      'Homey Energie (bewaard)'
    );
    return JSON.stringify({ ...day, moments: dayMoments(qs) });
  };

  it('two years of 30 devices: small slices, a small answer, no quarters', async () => {
    const s = empty();
    const all = dates('2027-01-01', 731); // 2028 has 366 days
    s.writeContext(all.map((d, k) => dayContext(madeUpDay(d, k, 30))));
    // Every day evaluated twice (a new version works 14 days out again).
    s.writeContext(
      all.flatMap(d => {
        const row = evalContext(evalDay(d, 1, 2));
        const value = realEval(d);
        return [
          { ...row, value },
          { ...row, ts: row.ts + 86_400, value },
        ];
      })
    );
    // Other rows of the same table that must stay out.
    s.writeContext(
      all.map(d => ({
        ...evalContext(evalDay(d, 1, 2)),
        key: 'tune',
        value: 'x'.repeat(5000),
      }))
    );
    const w = watched(s);
    const d = await data(w.spy, 'year', '2028', '2029-01-20');
    expect(d.tot.days).toBe(366);
    expect(d.prev?.days).toBe(365);
    expect(d.cal).toHaveLength(366);
    expect(d.cost?.days).toBe(366);
    expect([...w.used].filter(n => !ALLOWED.includes(n))).toEqual([]);
    // One row per day of both years, 12 months of evaluations and the 15
    // days after the last one. The rows of a day are asked at one moment.
    expect(w.slices).toHaveLength(366 + 12 + 1 + 365);
    const spans = w.slices.map(x => x.toS - x.fromS);
    expect(spans.filter(x => x === 1)).toHaveLength(366 + 365);
    expect(Math.max(...spans)).toBeLessThanOrEqual(31 * 86_400 + 3600);
    // The evaluations are visited once, not half of them twice.
    const wide = w.slices.filter(x => x.toS - x.fromS > 1);
    wide.slice(1).forEach((x, i) => expect(x.fromS).toBe(wide[i]!.toS));
    // At most a month of days and its evaluations at a time.
    expect(Math.max(...wide.map(x => x.rows)) + 31).toBeLessThanOrEqual(250);
    const day = Math.max(
      ...w.slices.filter(x => x.rows === 1).map(x => x.bytes)
    );
    expect(Math.max(...wide.map(x => x.bytes)) + 31 * day).toBeLessThanOrEqual(
      400_000
    );
    expect(JSON.stringify({ ok: true, data: d }).length).toBeLessThanOrEqual(
      60_000
    );
  });

  it('lets other work in between the months', async () => {
    const s = empty();
    s.writeContext(
      dates('2026-01-01', 365).map((d, k) => dayContext(madeUpDay(d, k)))
    );
    let turns = 0;
    let done = false;
    const tick = (): void => {
      turns++;
      if (!done) setImmediate(tick);
    };
    setImmediate(tick);
    await data(s, 'year', '2026', '2027-01-20');
    done = true;
    expect(turns).toBeGreaterThanOrEqual(12);
  });
});

describe('one at a time', () => {
  it('shares the same question, lets another one wait, keeps nothing', async () => {
    const queue = new OneAtATime<string>();
    const log: string[] = [];
    const open: Array<() => void> = [];
    const make = (name: string) => () => {
      log.push(`start ${name}`);
      return new Promise<string>(resolve => {
        open.push(() => {
          log.push(`end ${name}`);
          resolve(name);
        });
      });
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const a1 = queue.run('a', make('a'));
    const a2 = queue.run('a', make('a'));
    const b = queue.run('b', make('b'));
    expect(a2).toBe(a1);
    await settle();
    expect(log).toEqual(['start a']);
    open.shift()!();
    await settle();
    expect(log).toEqual(['start a', 'end a', 'start b']);
    open.shift()!();
    expect(await Promise.all([a1, a2, b])).toEqual(['a', 'a', 'b']);
    // Asked again: made again.
    const again = queue.run('a', make('a'));
    await settle();
    expect(log.at(-1)).toBe('start a');
    open.shift()!();
    expect(await again).toBe('a');
  });

  it('goes on after a failure', async () => {
    const queue = new OneAtATime<number>();
    const bad = queue.run('a', () => Promise.reject(new Error('no')));
    const good = queue.run('b', () => Promise.resolve(2));
    await expect(bad).rejects.toThrow('no');
    expect(await good).toBe(2);
    expect(await queue.run('a', () => Promise.resolve(1))).toBe(1);
  });
});
