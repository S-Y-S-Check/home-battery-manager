import { copyFileSync } from 'node:fs';
import type { SqliteStorage } from '../../lib/db/sqlite-storage';
import { quarterStart } from '../../lib/db/time';
import { prepare } from '../../lib/backup/file';
import type { MergeFirst, MergeOpts } from '../../lib/backup/inside';
import { merge, sinceOf } from '../../lib/backup/merge';
import {
  META,
  SIGNAL_BREAKS_META,
  withBreaks,
} from '../../lib/recorder/summarizer';
import {
  App,
  chance,
  CLEAN,
  house,
  live,
  NEW_BATTERY,
  OLD_BATTERY,
  oldShape,
  OTHER,
  Shelf,
  TICKED,
  type Ticks,
  ZONE,
} from './house';

/**
 * One random case of putting a back-up back, on the database alone: a house
 * that was measured without a break (but for the hole) against the same house
 * cut in a back-up and a clean installation that are merged. Every row of
 * minute, raw, quarter, hour and day has to be the same, and what the app
 * makes of it afterwards.
 */

/** What happened between the back-up and putting it back. */
export const KINDS = [
  /** Away for half an hour to three hours. */
  'plain',
  /** Away for some minutes, for none, for less than an hour. */
  'quarter',
  'none',
  'hour',
  /** Away for days, for weeks. */
  'days',
  'weeks',
  /** An older back-up on an app that was never away. */
  'old',
  /** Newer than what the app of now began with. */
  'between',
  /** Another meter in the clean days. */
  'other',
  /** Put back within minutes; and also away for minutes only. */
  'young',
  'short',
  /** Around a change of the clock. */
  'clock',
  /** Databases as the first versions made them. */
  'shape',
] as const;
export type Kind = (typeof KINDS)[number];

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;
/** 25-10-2026 and 28-3-2027, 00:00 UTC: the nights the clock changes. */
const CLOCKS = [1_792_886_400, 1_806_192_000];

type Row = Record<string, unknown>;
const TABLES = ['minute', 'raw', 'quarter', 'hour', 'day'] as const;

/** Every row by its name, with one name for the battery. */
function rowsOf(storage: SqliteStorage, table: string): string[] {
  const sql =
    table === 'minute'
      ? 'SELECT ts, ok, failed FROM minute ORDER BY ts'
      : `SELECT s.key AS k, x.* FROM ${table} x JOIN signal s ON s.id = x.signal_id ORDER BY x.ts, s.key`;
  return (storage.connection().prepare(sql).all() as Row[]).map(
    ({ signal_id: _, ...r }) =>
      JSON.stringify(r).replaceAll(NEW_BATTERY, OLD_BATTERY)
  );
}
const textsOf = (storage: SqliteStorage): string[] =>
  (
    storage
      .connection()
      .prepare(
        "SELECT ts, source, key, value FROM context WHERE source LIKE 'device:%' ORDER BY ts, source, key"
      )
      .all() as Row[]
  ).map(r => JSON.stringify(r).replaceAll(NEW_BATTERY, OLD_BATTERY));

/** All of it, to see whether something changed. */
export const dump = (storage: SqliteStorage): string =>
  JSON.stringify(
    [...TABLES, 'signal', 'meta', 'context', 'event', 'insights'].map(t =>
      storage.connection().prepare(`SELECT * FROM ${t}`).all()
    )
  );

function minutesOf(storage: SqliteStorage): Map<number, number> {
  const out = new Map<number, number>();
  for (const { ts } of storage.readMinutes(0, 1e11)) {
    const q = quarterStart(ts);
    out.set(q, (out.get(q) ?? 0) + 1);
  }
  return out;
}

/**
 * The battery in this database was paired again at `atS`. An open storage does
 * not see that: it knows its signals by heart.
 */
function pairAgain(shelf: Shelf, name: string, atS: number): void {
  const storage = shelf.db(name);
  const db = storage.connection();
  const own = (
    db
      .prepare('SELECT id, key FROM signal WHERE device_id = ?')
      .all(OLD_BATTERY) as Array<{ id: number; key: string }>
  ).map(s => ({ ...s, key: s.key.replace(OLD_BATTERY, NEW_BATTERY) }));
  for (const s of own) {
    db.prepare('UPDATE signal SET key = ?, device_id = ? WHERE id = ?').run(
      s.key,
      NEW_BATTERY,
      s.id
    );
  }
  db.prepare('UPDATE context SET source = ? WHERE source = ?').run(
    `device:${NEW_BATTERY}`,
    `device:${OLD_BATTERY}`
  );
  storage.setMeta(
    SIGNAL_BREAKS_META,
    withBreaks(storage, new Map(own.map(s => [s.id, quarterStart(atS)])))
  );
  storage.close();
}

export interface Told {
  problems: string[];
  /** For the count: what this case went through. */
  did: string[];
}

export async function randomCase(seed: number, kind: Kind): Promise<Told> {
  const R = (...a: Array<string | number>): number => chance('g', seed, ...a);
  const did: string[] = [];
  const problems: string[] = [];
  const look = house(seed);
  const shelf = new Shelf();
  try {
    const base =
      kind === 'clock'
        ? CLOCKS[seed % 2]!
        : 1_796_000_000 + Math.floor(R('t') * 5e6);
    const t0 = base - Math.floor((0.1 + 0.4 * R('from')) * DAY);
    const made =
      kind === 'clock' ? base + Math.floor((R('m') - 0.3) * 4 * HOUR) : base;
    const some = 30 * MIN + 2.5 * HOUR * R('gap');
    const gap = {
      quarter: MIN + 700 * R('gap'),
      none: 0,
      hour: 15 * MIN + 43 * MIN * R('gap'),
      days: DAY * (1 + 3 * R('gap')),
      weeks: DAY * (10 + 25 * R('gap')),
      short: MIN + 600 * R('gap'),
    } as Partial<Record<Kind, number>>;
    const back = Math.floor(made + (gap[kind] ?? some));
    const len =
      kind === 'young' || kind === 'short'
        ? MIN + 700 * R('len')
        : DAY * (0.04 + 0.4 * R('len'));
    const clean: Ticks = kind === 'other' ? OTHER : CLEAN;

    // 1. The app from before, and its back-up.
    const bare = kind === 'shape';
    if (bare) oldShape(shelf.at('then'));
    const then = shelf.db('then');
    const half = t0 + (made - t0) * R('bare');
    // The very first ones had no values of the app itself.
    if (bare) await live(then, look, TICKED, t0, half, { bare });
    await live(then, look, TICKED, bare ? half : t0, made);
    shelf.copy(then, 'back');

    // 2. The app of now, up to the tap.
    const ids = new Map([[OLD_BATTERY, NEW_BATTERY]]);
    let ticks = clean;
    if (kind === 'old') {
      shelf.copy(then, 'now');
      ids.clear();
      ticks = TICKED;
    } else if (kind === 'between') {
      const older = shelf.db('older');
      await live(
        older,
        look,
        TICKED,
        t0,
        t0 + (made - t0) * (0.2 + 0.6 * R('mid'))
      );
      shelf.copy(older, 'now');
    } else if (bare && R('both') < 0.5) oldShape(shelf.at('now'));
    if (kind === 'between') pairAgain(shelf, 'now', back);
    const now = shelf.db('now');
    const again = { pairedAt: kind === 'old' ? 0 : back };
    const begin = kind === 'old' ? made : back;
    let tap = Math.floor(begin + len * (0.3 + 0.7 * R('tap')));
    // Now and then in the seconds after a quarter has ended and before the app
    // has closed it: the minute comes some seconds later.
    if (R('open') < 0.5) {
      tap = Math.max(quarterStart(tap) + 3, begin);
      did.push('open');
    }
    const app = new App(now, look, ticks, begin, again);
    await app.until(tap);

    // 3. Everything, while the app goes on.
    const work = shelf.at('work');
    const opts = (nowS: number, more: Partial<MergeOpts> = {}): MergeOpts => ({
      zone: ZONE,
      nowS,
      sinceS: 0,
      repaired: [...ids.values()],
      rawDays: 3650,
      battery: null,
      settings: 'backup',
      safe: false,
      breathe: () => Promise.resolve(),
      ...more,
    });
    const first = async (atS: number) => {
      copyFileSync(shelf.at('back'), work);
      await prepare(work, { ids, checks: {}, breathe: async () => {} });
      return merge(work, shelf.at('now'), opts(atS));
    };
    let sinceS = sinceOf(now, tap);
    let r = await first(tap);
    if (r.did === 'wait') {
      // Its quarter was not over yet: the app says from when it can.
      did.push('wait');
      const till = r.tillS + 20;
      await app.until(till);
      tap = till;
      sinceS = sinceOf(now, tap);
      r = await first(tap);
      if (r.did === 'wait') problems.push('waits twice');
    }
    if (r.did === 'same') {
      if (kind !== 'old' && kind !== 'short') problems.push('nothing to add');
      return { problems, did: [...did, 'same'] };
    }
    if (r.did === 'wait') return { problems, did };
    if (kind === 'old') problems.push('something to add');

    // 4. The app goes on, and is started again: the last part.
    let end = Math.floor(tap + R('wait') ** 2 * HOUR);
    if (quarterStart(end) === quarterStart(made)) end = tap;
    await app.until(end);
    const last = (first: MergeFirst) =>
      merge(work, shelf.at('now'), opts(end, { sinceS, first, safe: true }));
    await last(r.first);
    if (R('twice') < 0.3) {
      // Stopped right after it, before the app wrote that down: once more.
      did.push('twice');
      const read = shelf.db('work');
      const was = dump(read);
      read.close();
      await last(r.first);
      const read2 = shelf.db('work');
      if (dump(read2) !== was) problems.push('the last part twice differs');
      read2.close();
    }

    // 5. The app goes on with it, and beside it the house that never left.
    const after = end + MIN + Math.floor(R('after') ** 2 * 16 * HOUR);
    const merged = shelf.db('work');
    await live(merged, look, clean, end, after, again);

    const inThen = minutesOf(then);
    const inNow = minutesOf(now);
    const ofNow = (q: number): boolean =>
      (inNow.get(q) ?? 0) > (inThen.get(q) ?? 0);
    const lostThen = [...inThen.keys()].filter(ofNow);
    const lostNow = [...inNow.keys()].filter(
      q => q >= quarterStart(back) && !ofNow(q) && inThen.has(q)
    );
    shelf.copy(then, 'whole');
    const cut = shelf.db('whole');
    const db = cut.connection();
    for (const q of lostThen) {
      for (const t of ['minute', 'raw', 'quarter']) {
        db.prepare(`DELETE FROM ${t} WHERE ts >= ? AND ts < ?`).run(q, q + 900);
      }
    }
    const q0 = Math.min(...lostThen, Infinity);
    if (Number(cut.getMeta(META.quarterNext)) > q0) {
      cut.setMeta(META.quarterNext, String(q0));
    }
    cut.close();
    const from = lostNow.length > 0 ? Math.max(...lostNow) + 900 : back;
    pairAgain(shelf, 'whole', Math.ceil(from / 60) * 60);
    const whole = shelf.db('whole');
    await live(whole, look, clean, Math.min(from, end), end, again);
    await live(whole, look, clean, end, after, again);

    // All of now fell in the last quarter of the back-up, and the app went on
    // in that quarter: there is no house like it.
    if (from <= end) {
      for (const t of TABLES) {
        const a = rowsOf(whole, t);
        const b = rowsOf(merged, t);
        const inA = new Set(a);
        const inB = new Set(b);
        const onlyA = a.filter(x => !inB.has(x));
        const onlyB = b.filter(x => !inA.has(x));
        if (onlyA.length + onlyB.length > 0 || a.length !== b.length) {
          problems.push(
            `${t}: ${onlyA.length} only without a break, ${onlyB.length} only merged: ${onlyA[0]?.slice(0, 200)} <> ${onlyB[0]?.slice(0, 200)}`
          );
        }
      }
      for (const key of [META.quarterNext, META.hourNext, META.dayNext]) {
        const [a, b] = [whole.getMeta(key), merged.getMeta(key)];
        if (a !== b) problems.push(`${key}: ${a} <> ${b}`);
      }
      if (lostNow.length + lostThen.length === 0) {
        const [a, b] = [textsOf(whole), textsOf(merged)];
        if (a.join() !== b.join()) {
          problems.push(`texts: ${a.length} <> ${b.length}`);
        }
      }
    } else did.push('early');
    const texts = textsOf(merged);
    if (new Set(texts).size !== texts.length) problems.push('a text twice');
    const jumps = merged
      .connection()
      .prepare(
        "SELECT count(*) AS n FROM quarter q JOIN signal s ON s.id = q.signal_id WHERE s.kind = 'counter' AND (q.delta < 0 OR q.delta > 5)"
      )
      .get() as { n: number };
    if (jumps.n > 0) problems.push(`${jumps.n} quarters with a jump`);

    // 6. The same back-up once more: there is nothing to add.
    if (R('again') < 0.4) {
      did.push('again');
      const file = shelf.at('again');
      copyFileSync(shelf.at('back'), file);
      await prepare(file, { ids, checks: {}, breathe: async () => {} });
      const more = await merge(file, shelf.at('work'), opts(after));
      if (more.did !== 'same') problems.push(`once more: ${more.did}`);
    }
    return { problems, did };
  } finally {
    shelf.clear();
  }
}
