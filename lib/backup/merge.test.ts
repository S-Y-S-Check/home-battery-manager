import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteStorage } from '../db/sqlite-storage';
import type { Aggregate, ContextRow } from '../db/types';
import {
  App,
  CLEAN,
  house,
  live,
  NEW_BATTERY,
  OLD_BATTERY,
  Shelf,
  TICKED,
  ZONE,
  sqlite,
} from '../../test/backup/house';
import { dump } from '../../test/backup/random';
import { prepare } from './file';
import type { Merged, MergeOpts } from './inside';
import { NOTES_NOW } from './lists';
import { lookAt, merge, sinceOf } from './merge';

const HOUR = 3600;
const DAY = 86_400;
/** Friday 4-12-2026, 00:00 in Amsterdam. */
const DEC4 = Date.parse('2026-12-03T23:00:00Z') / 1000;

let shelf: Shelf;
beforeEach(() => {
  shelf = new Shelf();
});
afterEach(() => shelf.clear());

const opts = (nowS: number, more: Partial<MergeOpts> = {}): MergeOpts => ({
  zone: ZONE,
  nowS,
  sinceS: 0,
  repaired: [NEW_BATTERY],
  rawDays: 3650,
  battery: null,
  settings: 'backup',
  safe: false,
  breathe: () => Promise.resolve(),
  ...more,
});
type Done = Extract<Merged, { did: 'merged' }>;
const done = (m: Merged): Done => {
  expect(m.did).toBe('merged');
  return m as Done;
};
const all = (s: SqliteStorage, sql: string, ...values: unknown[]) =>
  s
    .connection()
    .prepare(sql)
    .all(...values) as Array<Record<string, unknown>>;

/** A database with these signals, `value` in every quarter of a stretch. */
function plain(
  name: string,
  keys: string[],
  from: number,
  to: number,
  value: (q: number) => number = () => 5
): { s: SqliteStorage; ids: number[] } {
  const s = shelf.db(name);
  const ids = keys.map(key => {
    const [deviceId, capability] = key.split('/') as [string, string];
    return s.ensureSignal(
      {
        key,
        deviceId,
        capability,
        deviceName: deviceId,
        title: capability,
        units: null,
        kind: 'gauge',
      },
      from
    );
  });
  for (let q = from; q < to; q += 900) {
    const v = value(q);
    s.writeMinute(
      { ts: q, ok: 1, failed: 0 },
      ids.map(signalId => ({ signalId, ts: q, value: v }))
    );
    s.writeAggregates(
      'quarter',
      ids.map((signalId): Aggregate => ({
        signalId,
        ts: q,
        n: 1,
        mean: v,
        min: v,
        max: v,
        first: v,
        last: v,
        delta: null,
        rise: null,
      }))
    );
  }
  s.setMeta('sum_quarter_next', String(to));
  s.setMeta('sum_hour_next', String(to - (to % HOUR)));
  s.setMeta('sum_day_next', String(DEC4));
  return { s, ids };
}
/** Then and now in one, all at once; the result opened. */
async function together(
  nowS: number,
  more: Partial<MergeOpts> = {}
): Promise<{ m: Merged; work: SqliteStorage; file: string }> {
  // A file of its own every time: the one before may still be open.
  const name = `work-${++times}`;
  copyFileSync(shelf.at('then'), shelf.at(name));
  const m = await merge(shelf.at(name), shelf.at('now'), opts(nowS, more));
  return { m, work: shelf.db(name), file: shelf.at(name) };
}
let times = 0;
const settle = (s: SqliteStorage): void =>
  s.connection().exec('PRAGMA wal_checkpoint(TRUNCATE)');

describe('the days of a back-up and the days of now', () => {
  const look = house('merge');
  /** A back-up of a morning, and the app of now from the evening on. */
  async function both(till = DEC4 + 21 * HOUR) {
    const then = shelf.db('then');
    await live(then, look, TICKED, DEC4 + 8 * HOUR, DEC4 + 11 * HOUR + 400);
    settle(then);
    const now = shelf.db('now');
    const app = new App(now, look, CLEAN, DEC4 + 18 * HOUR + 100, {
      pairedAt: DEC4 + 18 * HOUR,
    });
    await app.until(till);
    copyFileSync(shelf.at('then'), shelf.at('work'));
    await prepare(shelf.at('work'), {
      ids: new Map([[OLD_BATTERY, NEW_BATTERY]]),
      checks: {},
      breathe: async () => {},
    });
    return { now, app, till };
  }

  it('reads the database of now and changes nothing in it', async () => {
    const { now, till } = await both();
    // Not in the file yet but in its log, as in an app that runs.
    const files = [shelf.at('now'), `${shelf.at('now')}-wal`];
    expect(existsSync(files[1]!)).toBe(true);
    const was = files.map(f => readFileSync(f).toString('base64'));
    const before = dump(now);
    done(await merge(shelf.at('work'), shelf.at('now'), opts(till)));
    await lookAt(shelf.at('work'), shelf.at('now'), opts(till));
    expect(files.map(f => readFileSync(f).toString('base64'))).toEqual(was);
    expect(dump(now)).toBe(before);
  });

  it('tells the hole, to the minute, and the first day of now', async () => {
    const { till } = await both();
    const hole = { from: '2026-12-04 11:07', to: '2026-12-04 18:02' };
    expect(await lookAt(shelf.at('work'), shelf.at('now'), opts(till))).toEqual(
      { adds: true, hole }
    );
    const m = done(await merge(shelf.at('work'), shelf.at('now'), opts(till)));
    expect(m).toMatchObject({ hole, firstDay: '2026-12-04' });
  });

  it('a pause of minutes is no hole', async () => {
    const then = shelf.db('then');
    await live(then, look, TICKED, DEC4 + 8 * HOUR, DEC4 + 9 * HOUR);
    settle(then);
    await live(
      shelf.db('now'),
      look,
      TICKED,
      DEC4 + 9 * HOUR + 200,
      DEC4 + 10 * HOUR
    );
    const { m } = await together(DEC4 + 10 * HOUR);
    expect(done(m).hole).toBeNull();
  });

  it('waits until the quarter of the back-up is over', async () => {
    const then = shelf.db('then');
    const t = DEC4 + 9 * HOUR + 700;
    await live(then, look, TICKED, DEC4 + 8 * HOUR, t);
    settle(then);
    const app = new App(shelf.db('now'), look, CLEAN, t + 20);
    await app.until(t + 90);
    const { m, work } = await together(t + 90);
    expect(m).toEqual({ did: 'wait', tillS: DEC4 + 9 * HOUR + 900 });
    expect(all(work, 'SELECT max(ts) AS t FROM minute')).toEqual([
      { t: DEC4 + 9 * HOUR + 660 },
    ]);
  });

  it('says so when now has every quarter of it', async () => {
    const then = shelf.db('then');
    const app = new App(then, look, TICKED, DEC4 + 8 * HOUR);
    await app.until(DEC4 + 10 * HOUR + 300);
    shelf.copy(then, 'now');
    await app.until(DEC4 + 9 * HOUR); // no later than the copy
    const now = shelf.db('now');
    await live(now, look, TICKED, DEC4 + 10 * HOUR + 360, DEC4 + 11 * HOUR);
    const { m, file } = await together(DEC4 + 11 * HOUR);
    expect(m).toEqual({ did: 'same' });
    expect(await lookAt(file, shelf.at('now'), opts(DEC4 + 11 * HOUR))).toEqual(
      { adds: false, hole: null }
    );
  });

  it('nothing of now yet: only the back-up, and what comes later', async () => {
    const then = shelf.db('then');
    const made = DEC4 + 11 * HOUR + 400;
    await live(then, look, TICKED, DEC4 + 8 * HOUR, made);
    settle(then);
    const now = shelf.db('now');
    const tap = DEC4 + 12 * HOUR + 10;
    const sinceS = sinceOf(now, tap);
    const { m, work, file } = await together(tap, { repaired: [] });
    work.close();
    expect(done(m)).toEqual({
      did: 'merged',
      first: { joinS: null, oldRows: 0, backTo: DEC4 + 11 * HOUR + 900 },
      firstDay: null,
      hole: null,
    });
    await live(now, look, TICKED, tap, tap + 2 * HOUR);
    await merge(
      file,
      shelf.at('now'),
      opts(tap + 2 * HOUR, {
        repaired: [],
        sinceS,
        first: done(m).first,
        safe: true,
      })
    );
    const s = shelf.reopen(file);
    const hours = all(s, 'SELECT DISTINCT ts FROM hour ORDER BY ts');
    // The last hour of the back-up as well: it was not over then.
    expect(hours.map(h => (Number(h.ts) - DEC4) / HOUR)).toEqual([
      8, 9, 10, 11, 12, 13,
    ]);
  });

  it('the last part is all of it or nothing, wherever it stops', async () => {
    const { app, now, till } = await both();
    const sinceS = sinceOf(now, till);
    const first = done(
      await merge(shelf.at('work'), shelf.at('now'), opts(till))
    ).first;
    await app.until(till + 3000);
    const last = (step?: (pct: number) => void) =>
      merge(
        shelf.at('work'),
        shelf.at('now'),
        opts(till + 3000, { sinceS, first, safe: true, step })
      );
    const read = (): string => {
      const s = shelf.db('work');
      const text = dump(s);
      s.close();
      return text;
    };
    const was = read();
    for (const at of [5, 60, 70, 85, 95, 100]) {
      await expect(
        last(pct => {
          if (pct >= at) throw new Error(`stopped at ${at}`);
        })
      ).rejects.toThrow('stopped');
      expect(read() === was, `after ${at}`).toBe(true);
    }
    done(await last());
    expect(read() === was).toBe(false);
  });

  it('gives its place to other work in every stage, and stops when asked', async () => {
    const { till, now } = await both();
    now.writeInsights([{ signalId: 1, ts: DEC4 - DAY, res: HOUR, value: 1 }]);
    now.writeEvent({ ts: till, kind: 'x', text: 'x' });
    const row = { ts: DEC4, source: 'ems:strat', key: 'day', value: '{}' };
    now.writeContext([row]);
    // A slow Homey: every bit of work is enough for a rest.
    let ms = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (ms += 30));
    const from = new Map<string, number>();
    const breathe = async (): Promise<void> => {
      const stack = new Error().stack ?? '';
      for (const [, name] of stack.matchAll(
        /at (?:async )?(?:_?Merging\.)?(\w+) /g
      )) {
        from.set(name!, (from.get(name!) ?? 0) + 1);
      }
    };
    const pct: number[] = [];
    const o = opts(till, { breathe, step: x => pct.push(x), rawDays: 1 / 8 });
    done(await merge(shelf.at('work'), shelf.at('now'), o));
    for (const stage of ['closeOwn', 'rows', 'texts', 'history', 'trim']) {
      expect(from.get(stage), stage).toBeGreaterThan(0);
    }
    expect(from.get('joined')).toBe(1);
    // After each of two hours and the day; and after the one kind of row.
    expect(from.get('sums')).toBe(3);
    expect(from.get('days')).toBe(1);
    // And says how far it is all the while.
    expect(pct).toEqual([...pct].sort((a, b) => a - b));
    expect(pct).toEqual(expect.arrayContaining([5, 60, 70, 85, 95, 100]));
    expect(pct.filter(x => x > 5 && x < 60).length).toBeGreaterThan(3);
    await expect(
      merge(
        shelf.at('work'),
        shelf.at('now'),
        opts(till, { breathe: () => Promise.reject(new Error('enough')) })
      )
    ).rejects.toThrow('enough');
  });

  it('[S] at the start the disk has all of it, or what to take it back with', async () => {
    const { app, now, till } = await both();
    const sinceS = sinceOf(now, till);
    const journal = `${shelf.at('work')}-journal`;
    const seen: boolean[] = [];
    const step = (): void => void seen.push(existsSync(journal));
    const { first } = done(
      await merge(shelf.at('work'), shelf.at('now'), opts(till, { step }))
    );
    // A work file that is thrown away needs none.
    expect(new Set(seen)).toEqual(new Set([false]));
    seen.length = 0;
    await app.until(till + 3000);
    const last = { sinceS, first, safe: true, step };
    await merge(shelf.at('work'), shelf.at('now'), opts(till + 3000, last));
    expect(seen.at(-1)).toBe(true);
    expect(existsSync(journal)).toBe(false);
  });

  it('counters go on from the back-up; those that were paired again begin anew', async () => {
    const then = shelf.db('then');
    const made = DEC4 + 9 * HOUR - 60;
    await live(then, look, TICKED, DEC4 + 8 * HOUR, made);
    settle(then);
    // Away for some minutes: the first quarter of now follows directly.
    const back = DEC4 + 9 * HOUR + 200;
    const now = shelf.db('now');
    const app = new App(now, look, CLEAN, back, { pairedAt: back });
    const tap = DEC4 + 9.5 * HOUR + 30;
    await app.until(tap);
    copyFileSync(shelf.at('then'), shelf.at('work'));
    const ids = new Map([[OLD_BATTERY, NEW_BATTERY]]);
    await prepare(shelf.at('work'), {
      ids,
      checks: {},
      breathe: async () => {},
    });
    const first = done(
      await merge(shelf.at('work'), shelf.at('now'), opts(tap))
    );
    const delta = (key: string, h: number): number => {
      const s = shelf.db('work');
      const r = all(
        s,
        'SELECT q.first, q.last, q.delta FROM quarter q JOIN signal s ON s.id = q.signal_id WHERE s.key = ? AND q.ts = ?',
        key,
        DEC4 + h * HOUR
      )[0] as { first: number; last: number; delta: number };
      s.close();
      return Math.round((r.delta - (r.last - r.first)) * 1000);
    };
    const p1 = 'p1/meter_power.imported';
    const own = `${NEW_BATTERY}/meter_power.charged`;
    const check = (): void => {
      // 200 s and more between the last reading of then and the first of now.
      expect(delta(p1, 9)).toBeGreaterThan(25);
      expect(delta(own, 9)).toBe(0);
      // From a reading of now itself they all go on.
      expect(delta(p1, 9.25)).toBeGreaterThan(5);
      expect(delta(own, 9.25)).toBe(5);
    };
    check();
    // Once more, twice, at the start of the app.
    const last = opts(tap, {
      sinceS: sinceOf(now, tap),
      first: first.first,
      safe: true,
    });
    for (let n = 0; n < 2; n++) {
      done(await merge(shelf.at('work'), shelf.at('now'), last));
      check();
    }
  });

  it('counters go on over every place where now begins, not only the last', async () => {
    const then = shelf.db('then');
    const at = (h: number): number => DEC4 + h * HOUR;
    // Another app ran from 8:30 to 8:45, and from 9:15 on.
    await live(then, look, TICKED, at(8), at(8.5) - 30);
    await live(then, look, TICKED, at(8.75), at(9.25) - 30);
    settle(then);
    const now = shelf.db('now');
    await live(now, look, CLEAN, at(8.5), at(8.75) - 30, { pairedAt: at(8) });
    await live(now, look, CLEAN, at(9.25), at(9.75), { pairedAt: at(8) });
    const { m, work } = await together(at(9.75), { repaired: [] });
    done(m);
    const gaps = all(
      work,
      "SELECT q.ts, q.delta - (q.last - q.first) AS gap FROM quarter q JOIN signal s ON s.id = q.signal_id WHERE s.key = 'p1/meter_power.imported' ORDER BY q.ts"
    );
    // Between two quarters lies a minute, also where now begins (8:30 and
    // 9:15). The one of then at 8:45 is as then summarised it: after a hole.
    expect(gaps.map(g => Number(g.gap) > 0.005)).toEqual([
      false,
      true,
      true,
      false,
      true,
      true,
    ]);
  });
  it.each([
    ['the one after the back-up', 0],
    ['its last one, of which now has more', 4],
  ])(
    'a meter that was paired again counts from 0 in the quarter that is open: %s',
    async (_, minutes) => {
      const at = DEC4 + 9 * HOUR;
      const made = at + (minutes - 1) * 60 + 5;
      const then = shelf.db('then');
      await live(then, look, TICKED, DEC4 + 8 * HOUR, made);
      settle(then);
      const back = at + 300;
      const now = shelf.db('now');
      const app = new App(now, look, CLEAN, back, { pairedAt: back });
      const tap = back + 500;
      await app.until(tap);
      copyFileSync(shelf.at('then'), shelf.at('work'));
      const ids = new Map([[OLD_BATTERY, NEW_BATTERY]]);
      await prepare(shelf.at('work'), {
        ids,
        checks: {},
        breathe: async () => {},
      });
      done(await merge(shelf.at('work'), shelf.at('now'), opts(tap)));
      const s = shelf.db('work');
      const own = s
        .listSignals()
        .filter(x => x.deviceId === NEW_BATTERY)
        .map(x => [String(x.id), at]);
      expect(own).toHaveLength(3);
      expect(JSON.parse(s.getMeta('signal_breaks')!)).toEqual(
        Object.fromEntries(own)
      );
    }
  );
  it('nothing of what went on then, and what goes on now', async () => {
    const { till, now } = await both();
    const work = shelf.db('work');
    for (const key of NOTES_NOW) work.setMeta(key, 'then');
    settle(work);
    const [one, ...rest] = NOTES_NOW;
    now.setMeta(one!, 'now');
    done(await merge(shelf.at('work'), shelf.at('now'), opts(till)));
    const s = shelf.db('work');
    expect(s.getMeta(one!)).toBe('now');
    for (const key of rest) expect(s.getMeta(key), key).toBeNull();
  });
});

describe('who has which quarter', () => {
  const Q0 = DEC4 + 10 * HOUR;
  /** So many minutes in each quarter from Q0 on; `who` is its value. */
  function measured(
    name: string,
    minutes: number[],
    who: number,
    o: { heap?: boolean; next?: number; kept?: boolean; read?: number } = {}
  ): SqliteStorage {
    const s = shelf.db(name);
    const def = {
      deviceId: 'p1',
      capability: 'w',
      deviceName: 'p1',
      title: 'w',
      units: null,
      kind: 'gauge' as const,
    };
    const ids = [s.ensureSignal({ ...def, key: 'p1/w' }, Q0)];
    if (o.heap !== false) {
      ids.push(s.ensureSignal({ ...def, key: 'app/heap_used_mb' }, Q0));
    }
    minutes.forEach((n, i) => {
      const ts = Q0 + i * 900;
      if (n === 0) return;
      for (let m = 0; m < n && o.kept !== false; m++) {
        // Of then the last minutes of a quarter, of now the first ones.
        const t = ts + (who === 1 ? 15 - n + m : m) * 60;
        s.writeMinute(
          { ts: t, ok: 1, failed: 0 },
          m === 0 ? ids.map(signalId => ({ signalId, ts, value: who })) : []
        );
      }
      if (ts >= (o.next ?? Infinity)) return;
      const v = { mean: who, min: who, max: who, first: who, last: who };
      s.writeAggregates(
        'quarter',
        ids.map(signalId => ({
          signalId,
          ts,
          n: o.read ?? n,
          ...v,
          delta: null,
          rise: null,
        }))
      );
    });
    const end = o.next ?? Q0 + minutes.length * 900;
    s.setMeta('sum_quarter_next', String(end));
    s.setMeta('sum_hour_next', String(end - (end % HOUR)));
    s.setMeta('sum_day_next', String(DEC4));
    return s;
  }
  /** Of whom each quarter is afterwards: 1 then, 2 now; and only of him. */
  const owners = async (then: number[], now: number[]): Promise<unknown[]> => {
    const { m, work } = await together(Q0 + now.length * 900, { repaired: [] });
    done(m);
    return now.map((_, i) => {
      const at = Q0 + i * 900;
      const q = all(work, 'SELECT mean FROM quarter WHERE ts = ?', at)[0];
      const raw = all(work, 'SELECT value FROM raw WHERE ts = ?', at)[0];
      if (raw !== undefined) expect(raw.value).toBe(q?.mean);
      const { n } = all(
        work,
        'SELECT count(*) AS n FROM minute WHERE ts >= ? AND ts < ?',
        at,
        at + 900
      )[0]!;
      // None: they are not kept any more, of either of them.
      if (n !== 0) expect(n).toBe(q?.mean === 1 ? then[i] : now[i]);
      return q?.mean ?? 0;
    });
  };

  it.each([
    ['by the value of the app itself', {}],
    ['without it by the minutes', { heap: false }],
    ['whose meters were away most of the time, by the minutes', { read: 1 }],
    ['whose minutes are gone, by its summary', { kept: false }],
    [
      'without either by the value that was there most',
      { heap: false, kept: false },
    ],
  ])(
    'the one with the most minutes, as alike the back-up: %s',
    async (_, o) => {
      const a = [15, 10, 10, 10, 12, 15, 0, 15];
      const b = [15, 12, 12, 12, 10, 0, 7, 15, 15, 3];
      settle(measured('then', a, 1, o));
      measured('now', b, 2, o);
      expect(await owners(a, b)).toEqual([1, 2, 2, 2, 1, 1, 2, 1, 2, 2]);
    }
  );

  it('now begins where its last stretch does, also in days of both', async () => {
    settle(measured('then', [15, 0, 10, 3], 1));
    measured('now', [0, 5, 10, 12, 15], 2);
    const { m } = await together(Q0 + 5 * 900);
    expect(done(m).first.joinS).toBe(Q0 + 3 * 900);
  });

  it('an hour and a day that now has not closed yet are open again', async () => {
    // The app of now was just started: it has summarised nothing yet.
    const then = measured('then', [15, 15, 15, 3, 15, 15, 15, 15], 1);
    const v = { mean: 1, min: 1, max: 1, first: 1, last: 1 };
    const row = { signalId: 1, n: 60, ...v, delta: null, rise: null };
    then.writeAggregates('hour', [
      { ...row, ts: Q0 - HOUR },
      { ...row, ts: Q0 },
      { ...row, ts: Q0 + HOUR },
    ]);
    then.writeAggregates('day', [
      { ...row, ts: DEC4 - DAY },
      { ...row, ts: DEC4 },
    ]);
    for (const what of ['quarter', 'hour', 'day']) {
      then.setMeta(`sum_${what}_next`, String(DEC4 + DAY));
    }
    settle(then);
    measured('now', [0, 0, 0, 15], 2, { next: Q0 });
    const { m, work } = await together(DEC4 + DAY + 60, { repaired: [] });
    done(m);
    expect(work.getMeta('sum_hour_next')).toBe(String(Q0));
    expect(work.getMeta('sum_day_next')).toBe(String(DEC4));
    expect(all(work, 'SELECT ts FROM hour')).toEqual([{ ts: Q0 - HOUR }]);
    expect(all(work, 'SELECT ts FROM day')).toEqual([{ ts: DEC4 - DAY }]);
  });

  it('nor after its end, when the back-up is newer than that', async () => {
    settle(measured('then', [15, 3, 15, 15], 1));
    measured('now', [0, 15], 2);
    const { m, work } = await together(Q0 + 4 * 900, { repaired: [] });
    expect(done(m)).toMatchObject({ first: { joinS: Q0 + 900 }, hole: null });
    expect(work.getMeta('sum_quarter_next')).toBe(String(Q0 + 4 * 900));
  });

  it('a quarter of which some minutes are gone stays as it was summarised', async () => {
    settle(measured('then', [15], 1));
    const now = measured('now', [0, 15], 2);
    const q = Q0 + 900;
    now
      .connection()
      .exec(
        `DELETE FROM minute WHERE ts >= ${q} AND ts < ${q + 480}; DELETE FROM raw WHERE ts = ${q}; INSERT INTO raw VALUES (${q + 600}, 1, 7)`
      );
    const { m, work } = await together(Q0 + 2 * 900, { repaired: [] });
    done(m);
    expect(
      all(work, 'SELECT n, mean FROM quarter WHERE ts = ? AND signal_id = 1', q)
    ).toEqual([{ n: 15, mean: 2 }]);
  });

  it('the hours and the day that a quarter of now came into, again', async () => {
    // The back-up is of the next day: that day was closed in it.
    const then = measured('then', [15, 5, 15], 1);
    const midnight = DEC4 + DAY;
    const old = then.ensureSignal(
      {
        key: 'old/w',
        deviceId: 'old',
        capability: 'w',
        deviceName: 'old',
        title: 'w',
        units: null,
        kind: 'gauge',
      },
      Q0
    );
    // Something that was only measured in the quarter that goes away.
    const v = { mean: 1, min: 1, max: 1, first: 1, last: 1 };
    const row = { signalId: old, n: 5, ...v, delta: null, rise: null };
    then.writeAggregates('quarter', [{ ...row, ts: Q0 + 900 }]);
    then.writeAggregates('hour', [{ ...row, ts: Q0 }]);
    then.writeAggregates('day', [{ ...row, ts: DEC4 }]);
    then.writeMinute({ ts: midnight + 60, ok: 1, failed: 0 }, []);
    for (const what of ['quarter', 'hour', 'day']) {
      then.setMeta(`sum_${what}_next`, String(midnight));
    }
    settle(then);
    const next = Q0 + 57 * 900;
    measured('now', [0, 12, ...Array<number>(54).fill(0), 15], 2, { next });
    const { m, work } = await together(next, { repaired: [] });
    done(m);
    for (const [table, ts] of [
      ['hour', Q0],
      ['day', DEC4],
    ] as const) {
      const rows = all(
        work,
        `SELECT s.key, x.n, x.mean FROM ${table} x JOIN signal s ON s.id = x.signal_id WHERE x.ts = ? AND s.key <> 'app/heap_used_mb'`,
        ts
      );
      // 30 minutes of 1 and 12 of 2.
      expect(rows, table).toEqual([
        { key: 'p1/w', n: 42, mean: expect.closeTo(54 / 42, 6) as number },
      ]);
    }
  });

  it('a meter of now of which nothing comes in stays out', async () => {
    settle(measured('then', [15], 1));
    const now = measured('now', [0, 15], 2);
    const def = {
      capability: 'w',
      deviceName: 'x',
      title: 'w',
      units: null,
      kind: 'gauge' as const,
    };
    for (const id of ['gone', 'known']) {
      now.ensureSignal({ ...def, key: `${id}/w`, deviceId: id }, Q0 - DAY);
    }
    now.writeInsights([{ signalId: 4, ts: Q0 - 2 * DAY, res: HOUR, value: 1 }]);
    const { m, work } = await together(Q0 + 2 * 900, { repaired: [] });
    done(m);
    expect(work.listSignals().map(x => x.key)).toEqual([
      'p1/w',
      'app/heap_used_mb',
      'known/w',
    ]);
  });

  it('a number of then that was given away in now is one number afterwards', async () => {
    settle(measured('then', [15], 1));
    const now = measured('now', [0, 15], 2);
    // Signal 77 was put together with another one, and is not there any more.
    for (const d of [1, 2]) {
      now.writeContext([
        {
          ts: DEC4 - d * DAY,
          source: 'report:day',
          key: 'day',
          value: JSON.stringify({
            v: 2,
            date: `2026-12-0${4 - d}`,
            u: [[77, 5]],
          }),
        },
      ]);
    }
    now.writeMinute({ ts: DEC4 - 3 * DAY, ok: 1, failed: 0 }, []);
    now.writeAggregates('quarter', []);
    const { m, work } = await together(Q0 + 2 * 900, { repaired: [] });
    done(m);
    const used = all(
      work,
      "SELECT value FROM context WHERE source = 'report:day' ORDER BY ts"
    ).map(r => (JSON.parse(String(r.value)) as { u: number[][] }).u[0]![0]!);
    expect(used).toHaveLength(2);
    expect(used[0]).toBe(used[1]);
    expect(used[0]).toBeGreaterThan(2);
    expect(Number(work.getMeta('signal_id_top'))).toBe(used[0]);
  });

  it('waits while the quarter of the back-up goes on and would stay its own', async () => {
    const next = Q0 + 900;
    settle(measured('then', [15, 5], 1, { next }));
    const at = Q0 + 1500;
    // As many minutes: still the one of the back-up, and the app goes on in it.
    for (const n of [4, 5]) {
      measured('now', [0, n], 2, { next });
      expect((await together(at)).m, `${n}`).toEqual({
        did: 'wait',
        tillS: Q0 + 1800,
      });
    }
    measured('now', [0, 6], 2, { next });
    const { m, work } = await together(at);
    done(m);
    // The app goes on in it, and closes it when it is over.
    expect(work.getMeta('sum_quarter_next')).toBe(String(next));
    expect(all(work, 'SELECT * FROM quarter WHERE ts = ?', next)).toEqual([]);
    // Over: then it does not matter whose it is.
    measured('now', [15, 5], 2, { next });
    expect((await together(Q0 + 1800)).m.did).toBe('same');
  });

  it('a quarter that was over but not closed yet comes in the last part', async () => {
    settle(measured('then', [15], 1));
    // The tap comes three seconds after it ended, before the app summed it up.
    const next = Q0 + 2 * 900;
    const now = measured('now', [0, 15, 15], 2, { next });
    const tap = Q0 + 3 * 900 + 3;
    const sinceS = sinceOf(now, tap);
    const { m, work, file } = await together(tap, { repaired: [] });
    expect(work.getMeta('sum_quarter_next')).toBe(String(next));
    expect(all(work, 'SELECT * FROM quarter WHERE ts = ?', next)).toEqual([]);
    work.close();
    measured('now', [0, 0, 15], 2);
    const { first } = done(m);
    const more = { repaired: [], sinceS, first, safe: true };
    await merge(file, shelf.at('now'), opts(tap + 30, more));
    const s = shelf.reopen(file);
    expect(all(s, 'SELECT mean, n FROM quarter WHERE ts = ?', next)[0]).toEqual(
      {
        mean: 2,
        n: 15,
      }
    );
    expect(s.getMeta('sum_quarter_next')).toBe(String(next + 900));
  });

  it('rests while it looks who has which, also over days that are alike', async () => {
    const five = [15, 15, 15, 15, 15];
    const then = measured('then', five, 1);
    const now = measured('now', five, 2);
    let ms = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (ms += 30));
    let n = 0;
    const breathe = async (): Promise<void> => void (n += 1);
    const look = () =>
      lookAt(shelf.at('then'), shelf.at('now'), {
        ...opts(Q0 + five.length * 900),
        breathe,
      });
    await look();
    expect(n).toBe(5);
    // Two days that are alike: a rest after each of them.
    const day = { signalId: 2, n: 1440, mean: 4, min: 4, max: 4, first: 4 };
    for (const s of [then, now]) {
      for (const ts of [DEC4 - 2 * DAY, DEC4 - DAY]) {
        s.writeAggregates('day', [
          { ...day, ts, last: 4, delta: null, rise: null },
        ]);
      }
      s.writeMinute({ ts: DEC4 - 2 * DAY, ok: 1, failed: 0 }, []);
    }
    n = 0;
    await look();
    // And 40 quarters of the fourth before it begins.
    expect(n).toBe(2 + 40 + 5);
  });

  it('a whole day that both measured alike is not looked at any further', async () => {
    const day = Array.from({ length: 80 }, () => 15);
    const then = measured('then', [...day, 15], 1);
    const now = measured('now', [...day, 0, 15], 2);
    const heap = {
      signalId: 2,
      ts: DEC4,
      n: 1200,
      mean: 41.5,
      min: 1,
      max: 90,
      first: 4,
      last: 5,
      delta: null,
      rise: null,
    };
    for (const s of [then, now]) s.writeAggregates('day', [heap]);
    // Would it look, now would win this one.
    now.writeAggregates('quarter', [{ ...heap, ts: Q0, n: 16 }]);
    settle(then);
    // From before midnight on: it begins with that day.
    now.writeMinute({ ts: DEC4 - 900, ok: 1, failed: 0 }, []);
    now.writeAggregates('quarter', [{ ...heap, ts: DEC4 - 900, n: 1 }]);
    const { work } = await together(Q0 + 82 * 900, { repaired: [] });
    const mean = (ts: number): unknown =>
      all(
        work,
        'SELECT mean FROM quarter WHERE ts = ? AND signal_id = 1',
        ts
      )[0]?.mean;
    expect(mean(Q0)).toBe(1);
    // Another day than that: every quarter.
    heap.mean = 41.6;
    now.writeAggregates('day', [heap]);
    work.close();
    const { work: again } = await together(Q0 + 82 * 900, { repaired: [] });
    expect(
      all(again, 'SELECT n FROM quarter WHERE ts = ? AND signal_id = 2', Q0)
    ).toEqual([{ n: 16 }]);
  });

  it('nothing in the back-up: nothing to add; nothing in now: all of it', async () => {
    settle(measured('then', [], 1));
    const now = measured('now', [15], 2);
    expect((await together(Q0 + 900)).m).toEqual({ did: 'same' });
    now.connection().exec('DELETE FROM minute; DELETE FROM quarter');
    settle(measured('then', [15], 1));
    copyFileSync(shelf.at('then'), shelf.at('look'));
    expect(
      await lookAt(shelf.at('look'), shelf.at('now'), opts(Q0 + 900))
    ).toEqual({ adds: true, hole: null });
  });

  it('a clock that was wrong for a while is no measurement', async () => {
    settle(measured('then', [15], 1));
    const now = measured('now', [0, 0, 15], 2);
    now.writeMinute({ ts: 600, ok: 1, failed: 0 }, []);
    now.writeMinute({ ts: Q0 + 9 * DAY, ok: 1, failed: 0 }, []);
    const { m, work } = await together(Q0 + 3 * 900);
    expect(done(m)).toMatchObject({
      firstDay: '2026-12-04',
      hole: { from: '2026-12-04 10:15', to: '2026-12-04 10:30' },
    });
    expect(
      all(work, 'SELECT min(ts) AS a, max(ts) AS b FROM minute')[0]
    ).toEqual({ a: Q0, b: Q0 + 2 * 900 + 14 * 60 });
  });

  it('nothing to add: then a hole that now has itself is not told', async () => {
    settle(measured('then', [15], 1));
    measured('now', [15, 0, 15], 2);
    copyFileSync(shelf.at('then'), shelf.at('look'));
    expect(
      await lookAt(shelf.at('look'), shelf.at('now'), opts(Q0 + 3 * 900))
    ).toEqual({ adds: false, hole: null });
  });

  it('how a file is opened: guarded only at the start, and nothing beside it', async () => {
    settle(measured('then', [15], 1));
    measured('now', [0, 15], 2);
    const proto = sqlite.DatabaseSync.prototype as {
      exec(q: string): void;
      prepare(q: string): object;
    };
    const { exec, prepare: ask } = proto;
    let said: string[] = [];
    vi.spyOn(proto, 'exec').mockImplementation(function (
      this: object,
      q: string
    ) {
      said.push(q);
      exec.call(this, q);
    });
    vi.spyOn(proto, 'prepare').mockImplementation(function (
      this: object,
      q: string
    ) {
      said.push(q);
      return ask.call(this, q);
    });
    const { m, file } = await together(Q0 + 2 * 900, { repaired: [] });
    const pragmas = (): string =>
      said.filter(q => q.startsWith('PRAGMA')).join('; ');
    // What stops halfway is thrown away.
    expect(pragmas()).toContain('journal_mode=MEMORY');
    expect(pragmas()).toContain('synchronous=OFF');
    // A Homey may have no place for files of SQLite itself; and a file from
    // elsewhere has nothing to say.
    expect(pragmas()).toContain('temp_store=MEMORY');
    expect(pragmas()).toContain('trusted_schema=OFF');
    said = [];
    const { first } = done(m);
    const last = { repaired: [], sinceS: Q0 + 900, first, safe: true };
    await merge(file, shelf.at('now'), opts(Q0 + 2 * 900, last));
    expect(pragmas()).toContain('journal_mode=DELETE');
    expect(pragmas()).toContain('synchronous=FULL');
  });

  it('a hole without minutes any more is told by the quarter', async () => {
    settle(measured('then', [15], 1, { kept: false }));
    measured('now', [0, 0, 15], 2, { kept: false });
    const { m } = await together(Q0 + 3 * 900);
    expect(done(m).hole).toEqual({
      from: '2026-12-04 10:15',
      to: '2026-12-04 10:30',
    });
  });

  it('an older Node does not know a file with options: the file itself', async () => {
    settle(measured('then', [15], 1));
    measured('now', [0, 15], 2);
    const proto = sqlite.DatabaseSync.prototype as { exec(q: string): void };
    const { exec } = proto;
    const asked: string[] = [];
    vi.spyOn(proto, 'exec').mockImplementation(function (
      this: object,
      q: string
    ) {
      if (q.startsWith('ATTACH')) asked.push(q);
      if (q.includes('mode=ro')) throw new Error('unable to open database');
      exec.call(this, q);
    });
    const { m } = await together(Q0 + 2 * 900);
    expect(done(m).first.joinS).toBe(Q0 + 900);
    expect(asked).toHaveLength(2);
  });
});

describe('where the last part begins', () => {
  const of = (next: string | null, nowS: number): number =>
    sinceOf({ getMeta: () => next }, nowS) - DEC4;
  it('the hour of the first quarter that is not closed', () => {
    // 10:00:03: the quarter of 09:45 is over, but the app has not closed it.
    expect(of(String(DEC4 + 9.75 * HOUR), DEC4 + 10 * HOUR + 3)).toBe(9 * HOUR);
    expect(of(String(DEC4 + 10 * HOUR), DEC4 + 10 * HOUR + 30)).toBe(10 * HOUR);
    expect(of(null, DEC4 + 10.5 * HOUR)).toBe(10 * HOUR);
    // A clock that went back.
    expect(of(String(DEC4 + 12 * HOUR), DEC4 + 10.5 * HOUR)).toBe(10 * HOUR);
  });
});

describe('rows of text', () => {
  const T1 = DEC4 + 5 * DAY;
  const NOW = T1 + 2 * DAY + 9 * HOUR;
  const row = (
    ts: number,
    source: string,
    key: string,
    value: unknown
  ): ContextRow => ({
    ts,
    source,
    key,
    value: typeof value === 'string' ? value : JSON.stringify(value),
  });
  const day = (n: number, more: object = {}) => {
    const ts = DEC4 + n * DAY;
    const date = new Date((ts + 12 * HOUR) * 1000).toISOString().slice(0, 10);
    return { ts, value: { v: 2, date, ...more } };
  };
  /** Five days of then; two days and a morning of now. */
  function world(then: ContextRow[], now: ContextRow[]) {
    const a = plain('then', ['p1/w', 'plug/w'], DEC4, T1);
    const b = plain('now', ['x/w', 'plug/w', 'new/w'], T1, NOW);
    a.s.writeContext(then);
    b.s.writeContext(now);
    settle(a.s);
    return { a, b };
  }
  const texts = (s: SqliteStorage): Array<[string, string, string]> =>
    all(s, 'SELECT source, key, value FROM context ORDER BY ts, rowid').map(
      r => [String(r.source), String(r.key), String(r.value)]
    );

  it('what was seen or planned: of both, and never the same row twice', async () => {
    const same = row(T1 - 60, 'ems:shadow', 'run', { a: 1 });
    world(
      [row(DEC4, 'ems:prices', 'actual', 'p'), same],
      [same, row(T1, 'ems:shadow', 'run', { a: 1 })]
    );
    const { work } = await together(NOW);
    expect(texts(work)).toEqual([
      ['ems:prices', 'actual', 'p'],
      ['ems:shadow', 'run', '{"a":1}'],
      ['ems:shadow', 'run', '{"a":1}'],
    ]);
  });

  it('at the start only of the last days: the rest is there already', async () => {
    const old = row(T1, 'ems:shadow', 'run', 'old');
    const late = row(NOW - DAY, 'ems:shadow', 'run', 'late');
    const { b } = world([], [old, late]);
    const { m, file } = await together(NOW);
    const work = shelf.reopen(file);
    work.connection().exec('DELETE FROM context');
    work.close();
    // Written after the first part, with a time of before it.
    b.s.writeContext([row(NOW - 2 * DAY + 60, 'ems:shadow', 'run', 'new')]);
    const last = { sinceS: NOW, first: done(m).first, safe: true };
    await merge(file, shelf.at('now'), opts(NOW + 60, last));
    expect(texts(shelf.reopen(file)).map(([, , v]) => v)).toEqual([
      'new',
      'late',
    ]);
  });

  it('events too', async () => {
    const { a, b } = world([], []);
    const event = { ts: T1 - 60, kind: 'notify', text: 'x', data: null };
    a.s.writeEvent(event);
    b.s.writeEvent(event);
    b.s.writeEvent({ ...event, ts: T1 });
    b.s.writeEvent({ ...event, data: '1' });
    settle(a.s);
    const { work } = await together(NOW);
    expect(all(work, 'SELECT ts, data FROM event ORDER BY ts, data')).toEqual([
      { ts: T1 - 60, data: null },
      { ts: T1 - 60, data: '1' },
      { ts: T1, data: null },
    ]);
  });

  it('per day: of the back-up until now begins, then of now until it is done again', async () => {
    const days = (source: string, from: number, to: number, who: string) =>
      Array.from({ length: to - from }, (_, i) => {
        const d = day(from + i, { who });
        return row(d.ts, source, 'day', d.value);
      });
    world(
      [
        ...days('energy:day', 0, 6, 'then'),
        ...days('ems:peaks', 0, 6, 'then'),
        ...days('ems:eval', 0, 6, 'then'),
        row(DEC4 + 5 * DAY, 'energy:day', 'day', '{"half'),
        // Written the night after it, so on the day now began: of the day before.
        row(
          DEC4 + 5 * DAY + 600,
          'ems:strat',
          'day',
          '{"date":"2026-12-08","who":"late"}'
        ),
        row(
          DEC4 + 5 * DAY + 600,
          'ems:eval',
          'day',
          '{"date":"2026-12-08","who":"late"}'
        ),
        // Of a moment, not of a day: stays, also on the day now began.
        row(DEC4 + 5 * DAY + HOUR, 'device:p1', 'mode', 'then'),
      ],
      [
        ...days('energy:day', 4, 8, 'now'),
        ...days('ems:peaks', 5, 8, 'now'),
        ...days('ems:eval', 5, 8, 'now'),
        row(T1, 'ems:eval', 'other', 'x'),
      ]
    );
    const { m, work } = await together(NOW);
    expect(done(m).firstDay).toBe('2026-12-09');
    const who = (source: string): string[] =>
      texts(work)
        .filter(([s, k]) => s === source && k === 'day')
        .map(([, , v]) => {
          const d = JSON.parse(v) as { date: string; who: string; mg?: 1 };
          return `${d.date.slice(8)} ${d.who}${d.mg === 1 ? ' mg' : ''}`;
        });
    const own = ['04 then', '05 then', '06 then', '07 then', '08 then'];
    // Today is not over; the day before now began is of the back-up alone.
    expect(who('energy:day')).toEqual([...own, '09 now mg', '10 now mg']);
    // Filled in by the app itself, as are the comparisons of two weeks.
    expect(who('ems:peaks')).toEqual(own);
    expect(who('ems:eval')).toEqual([...own, '08 late']);
    expect(who('ems:strat')).toEqual(['08 late']);
    expect(texts(work).filter(([, k]) => k === 'other')).toHaveLength(1);
    expect(texts(work).filter(([, k]) => k === 'mode')).toHaveLength(1);
  });

  it('a comparison of longer ago comes along: the app does not go back so far', async () => {
    const d = day(5, { who: 'now' });
    world([], [row(d.ts, 'ems:eval', 'day', d.value)]);
    const later = NOW + 20 * DAY;
    const { work } = await together(later);
    // As it was: nobody works that one out again.
    expect(
      texts(work).map(([, , value]) => JSON.parse(value) as unknown)
    ).toEqual([d.value]);
  });

  it('a day that only the back-up has stays, also when now has days of before it', async () => {
    // First the oldest back-up was put back, and weeks later the one of the
    // days in between. Now: of day 0 to 5, 18 and a morning of 19, and later.
    const more = (s: SqliteStorage, from: number, to: number): void => {
      for (let q = from; q < to; q += 900) {
        s.writeMinute({ ts: q, ok: 1, failed: 0 }, [
          { signalId: 1, ts: q, value: 5 },
        ]);
      }
    };
    const at = (n: number, h = 0): number => DEC4 + n * DAY + h * HOUR;
    const a = plain('then', ['p1/w'], at(6, 5), at(8, 9));
    more(a.s, at(19, 9), at(22, 9));
    const b = plain('now', ['p1/w'], DEC4, at(6));
    more(b.s, at(18), at(19, 6));
    more(b.s, at(50), at(51));
    const kinds = [
      'energy:day',
      'report:day',
      'balance:day',
      'battery:eff',
      'ems:eval',
    ];
    const days = (who: string, ns: number[]): ContextRow[] =>
      kinds.flatMap(source =>
        ns.map(n => {
          const d = day(n, { who });
          return row(d.ts, source, 'day', d.value);
        })
      );
    a.s.writeContext(days('then', [6, 7, 19, 20, 21]));
    // Of the days without the app now has empty ones.
    b.s.writeContext(days('now', [0, 5, 6, 7, 8, 18, 19, 20, 21, 22]));
    settle(a.s);
    const { m, work } = await together(at(51));
    expect(done(m).firstDay).toBe('2026-12-04');
    const who = (source: string): string[] =>
      texts(work)
        .filter(([s]) => s === source)
        .map(([, , v]) => JSON.parse(v) as { date: string; who: string })
        .map(d => `${d.date.slice(8)} ${d.who}`)
        .sort();
    // The 23rd is of both: of now until the app has done it again. The 10th
    // began when a stretch of now had just ended.
    const own = ['10 then', '11 then', '24 then', '25 then'];
    const all = [
      ...['04 now', '09 now', '10 then', '11 then', '12 now'],
      ...['22 now', '23 now', '24 then', '25 then', '26 now'],
    ];
    expect(who('energy:day')).toEqual(all);
    expect(who('report:day')).toEqual(all);
    expect(who('ems:eval')).toEqual(all);
    expect(who('balance:day')).toEqual(own);
    expect(who('battery:eff')).toEqual(own);
  });

  it('a comparison of the last two weeks is done again, whoever has the day', async () => {
    const a = plain('then', ['p1/w'], T1, T1 + 3 * DAY);
    plain('now', ['p1/w'], DEC4, DEC4 + 2 * DAY);
    const d = day(6, { who: 'then' });
    a.s.writeContext([
      row(d.ts, 'ems:eval', 'day', d.value),
      // The rest of what it knows of that day stays.
      row(d.ts, 'energy:day', 'day', d.value),
      row(d.ts, 'battery:eff', 'day', d.value),
    ]);
    settle(a.s);
    const { work } = await together(T1 + 4 * DAY);
    expect(texts(work).map(([source]) => source)).toEqual([
      'energy:day',
      'battery:eff',
    ]);
  });

  it('the devices in the report by their number of then, also one that is gone', async () => {
    // Of now: x = 1, plug = 2, new = 3; signal 9 was merged into the plug.
    const use = (...ids: number[]) => ({
      u: ids.map(id => [id, 'name', 1.5, null]),
    });
    const d5 = day(5, use(1, 2, 9, 12));
    const { b } = world([], [row(d5.ts, 'report:day', 'day', d5.value)]);
    b.s.setMeta(
      'signalAliases',
      JSON.stringify([{ from: 9, to: 2, until: '2026-12-20' }])
    );
    const { work } = await together(NOW);
    const ids = new Map(work.listSignals().map(s => [s.key, s.id]));
    expect(ids.get('plug/w')).toBe(2);
    const value = JSON.parse(texts(work)[0]![2]) as { u: unknown[][] };
    const [x, plug, merged_, gone] = value.u.map(u => Number(u[0]));
    expect([x, plug, merged_]).toEqual([ids.get('x/w'), 2, 2]);
    // A number of its own, that no other signal ever gets.
    expect([...ids.values()]).not.toContain(gone);
    expect(Number(work.getMeta('signal_id_top'))).toBeGreaterThanOrEqual(gone!);
    expect(value.u[0]!.slice(1)).toEqual(['name', 1.5, null]);
  });

  it('a signal keeps the number of the back-up, a new one gets one never used', async () => {
    const { a } = world([], []);
    a.s.setMeta('signal_id_top', '40');
    settle(a.s);
    const { work } = await together(NOW);
    const signals = work.listSignals().map(s => [s.key, s.id]);
    expect(signals).toEqual([
      ['p1/w', 1],
      ['plug/w', 2],
      ['x/w', 41],
      ['new/w', 42],
    ]);
    const plug = work.listSignals()[1]!;
    expect([plug.firstSeen, plug.lastSeen]).toEqual([DEC4, T1]);
    expect(
      all(work, 'SELECT count(*) AS n FROM raw WHERE signal_id = 41')
    ).toEqual([{ n: (NOW - T1) / 900 }]);
  });
});

describe('the history of Homey from before the app', () => {
  const N0 = DEC4 + 15 * DAY;
  const blocks = (
    s: SqliteStorage,
    signalId: number,
    from: number,
    to: number,
    res: number
  ): void =>
    s.writeInsights(
      Array.from({ length: (to - from) / res }, (_, k) => ({
        signalId,
        ts: from + k * res,
        res,
        value: 100 + k,
      }))
    );
  it('of a known value only the hole, of a new one all of it, also later', async () => {
    const then = plain('then', ['p1/w'], DEC4, DEC4 + 5 * DAY);
    blocks(then.s, 1, DEC4 - 14 * DAY, DEC4, HOUR);
    settle(then.s);
    const now = plain('now', ['new/w', 'p1/w'], N0, N0 + 2 * DAY);
    // Fourteen days by the hour: four that the back-up measured itself.
    blocks(now.s, 2, N0 - 14 * DAY, N0, HOUR);
    const { m, work, file } = await together(N0 + 2 * DAY);
    work.close();
    const { first } = done(m);
    expect(first).toMatchObject({ oldRows: 336, backTo: DEC4 + 5 * DAY });
    const last = () =>
      merge(
        file,
        shelf.at('now'),
        opts(N0 + 2 * DAY + 60, { sinceS: N0 + 2 * DAY, first, safe: true })
      );
    // Nothing more came in: at the start nobody walks along it again.
    const open = shelf.reopen(file);
    const p1 = open.listSignals().find(x => x.key === 'p1/w')!.id;
    const hole = `signal_id = ${p1} AND ts = ${N0 - HOUR}`;
    open.connection().exec(`DELETE FROM insights WHERE ${hole}`);
    open.close();
    await last();
    const same = shelf.reopen(file);
    expect(all(same, `SELECT * FROM insights WHERE ${hole}`)).toEqual([]);
    same.close();
    // That of the new value comes in after everything was made ready.
    blocks(now.s, 1, N0 - 14 * DAY, N0, 6 * HOUR);
    await last();
    const s = shelf.reopen(file);
    const count = (key: string, from: number, to: number): unknown =>
      all(
        s,
        'SELECT count(*) AS n FROM insights i JOIN signal s ON s.id = i.signal_id WHERE s.key = ? AND i.ts >= ? AND i.ts < ?',
        key,
        from,
        to
      )[0]!.n;
    expect(count('p1/w', 0, DEC4)).toBe(336);
    expect(count('p1/w', DEC4, DEC4 + 5 * DAY)).toBe(0);
    expect(count('p1/w', DEC4 + 5 * DAY, N0)).toBe(240);
    expect(count('new/w', 0, N0)).toBe(56);
  });

  it('of a value that the back-up measured first: its own, not those of later', async () => {
    const then = plain('then', ['p1/w'], DEC4, DEC4 + 5 * DAY);
    blocks(then.s, 1, DEC4 - 2 * DAY, DEC4, HOUR);
    settle(then.s);
    const now = plain('now', ['p1/w'], N0, N0 + DAY);
    // Asked weeks later Homey has those days by six hours only.
    blocks(now.s, 1, DEC4 - 30 * DAY, DEC4, 6 * HOUR);
    const { work } = await together(N0 + DAY);
    expect(
      all(work, 'SELECT res, count(*) AS n FROM insights GROUP BY res')
    ).toEqual([{ res: HOUR, n: 48 }]);
  });

  it('of a value that now began to measure earlier: also what was before that', async () => {
    // The back-up is of a clean installation; now has the years before it.
    const then = plain('then', ['p1/w'], N0, N0 + 2 * DAY);
    blocks(then.s, 1, N0 - 40 * DAY, N0, 6 * HOUR);
    settle(then.s);
    const now = plain('now', ['p1/w', 'old/w'], DEC4, DEC4 + 5 * DAY);
    blocks(now.s, 1, DEC4 - 14 * DAY, DEC4, HOUR);
    blocks(now.s, 1, DEC4 + 5 * DAY, DEC4 + 6 * DAY, HOUR);
    blocks(now.s, 2, DEC4 - 14 * DAY, DEC4, HOUR);
    const { m, work } = await together(N0 + 3 * DAY);
    done(m);
    const count = (key: string, res: number): unknown =>
      all(
        work,
        'SELECT count(*) AS n FROM insights i JOIN signal s ON s.id = i.signal_id WHERE s.key = ? AND i.res = ?',
        key,
        res
      )[0]!.n;
    expect(count('p1/w', HOUR)).toBe(15 * 24);
    expect(count('p1/w', 6 * HOUR)).toBe(40 * 4);
    expect(count('old/w', HOUR)).toBe(14 * 24);
  });

  it('a value with only that history comes along as well', async () => {
    settle(plain('then', ['p1/w'], DEC4, DEC4 + DAY).s);
    const now = plain('now', ['old/w', 'p1/w'], N0, N0 + DAY);
    blocks(now.s, 1, N0 - DAY, N0, HOUR);
    now.s
      .connection()
      .exec(`UPDATE signal SET last_seen = ${N0 - 40 * DAY} WHERE id = 1`);
    const { work } = await together(N0 + DAY);
    expect(work.listSignals().map(s => s.key)).toContain('old/w');
    expect(all(work, 'SELECT count(*) AS n FROM insights')).toEqual([
      { n: 24 },
    ]);
  });
});

describe('minutes that are past the days they are kept', () => {
  it('go away in the work file, all summaries stay', async () => {
    settle(plain('then', ['p1/w'], DEC4, DEC4 + 5 * DAY).s);
    plain('now', ['p1/w'], DEC4 + 6 * DAY, DEC4 + 7 * DAY);
    const { work } = await together(DEC4 + 7 * DAY, { rawDays: 3 });
    const first = (table: string): unknown =>
      all(work, `SELECT min(ts) AS t FROM ${table}`)[0]!.t;
    expect(first('raw')).toBe(DEC4 + 4 * DAY);
    expect(first('minute')).toBe(DEC4 + 4 * DAY);
    expect(first('quarter')).toBe(DEC4);
  });
});

describe('[S] since when the battery is empty', () => {
  const BATTERY = 'bat/measure_battery';
  /** `then` until 10:00, `now` from `gap` hours later on. */
  async function empty(
    then: (h: number) => number,
    now: (h: number) => number,
    gap: number,
    battery: string | null = 'bat'
  ): Promise<number | null> {
    shelf.clear();
    shelf = new Shelf();
    const t1 = DEC4 + DAY + 10 * HOUR;
    const at = (f: (h: number) => number) => (q: number) =>
      f((q - DEC4 - DAY) / HOUR);
    settle(plain('then', [BATTERY], DEC4, t1, at(then)).s);
    const from = t1 + gap * HOUR;
    plain('now', [BATTERY], from, from + 3 * HOUR, at(now));
    const { work } = await together(from + 3 * HOUR, { battery });
    const watch = JSON.parse(work.getMeta('battery.watch') ?? '{}') as {
      drained?: number;
    };
    return watch.drained === undefined
      ? null
      : (watch.drained / 1000 - DEC4 - DAY) / HOUR;
  }
  it('empty before a night without the app and after it: all that time', async () => {
    expect(
      await empty(
        h => (h < 6 ? 40 : 10),
        () => 10,
        9
      )
    ).toBe(6);
  });
  it('the shown % may go one up now and then: it is still empty', async () => {
    const then = (h: number): number => (h < 6 ? 40 : h % 1 === 0 ? 14 : 12);
    expect(await empty(then, () => 13, 1)).toBe(6.25);
  });
  it('charged since: only from the last time that it was', async () => {
    const then = (h: number): number => (h < 6 || h === 8 ? 15 : 10);
    expect(await empty(then, () => 10, 9)).toBe(8.25);
    expect(
      await empty(
        () => 10,
        h => (h < 21 ? 15 : 10),
        9
      )
    ).toBe(21);
  });
  it('charged in the quarter that goes on: it is not empty any more', async () => {
    settle(plain('then', [BATTERY], DEC4, DEC4 + HOUR, () => 10).s);
    const from = DEC4 + 2 * HOUR;
    const now = plain('now', [BATTERY], from, from + HOUR, () => 10);
    now.s.writeMinute({ ts: from + HOUR, ok: 1, failed: 0 }, [
      { signalId: 1, ts: from + HOUR, value: 20 },
    ]);
    const { work } = await together(from + HOUR + 300, { battery: 'bat' });
    expect(work.getMeta('battery.watch')).toBeNull();
  });
  it('looks two months back, no further', async () => {
    const was = (days: number): Promise<number | null> =>
      empty(
        () => 10,
        () => 13,
        days * 24
      );
    expect(await was(59)).not.toBeNull();
    expect(await was(60)).toBeNull();
  });
  it('not empty now, or not known which battery: nothing', async () => {
    expect(
      await empty(
        () => 10,
        () => 15,
        9
      )
    ).toBeNull();
    expect(
      await empty(
        () => 10,
        () => 13,
        9
      )
    ).toBe(-24);
    expect(
      await empty(
        () => 14,
        () => 13,
        9
      )
    ).toBeNull();
    expect(
      await empty(
        () => 10,
        () => 10,
        9,
        null
      )
    ).toBeNull();
    expect(
      await empty(
        () => 10,
        () => 10,
        9,
        'other'
      )
    ).toBeNull();
  });
});
