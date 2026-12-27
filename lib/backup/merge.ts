import { pathToFileURL } from 'node:url';
import { nextSignalId, SIGNAL_TOP_META } from '../db/merge';
import {
  SqliteStorage,
  type SqliteDatabase,
  type SqliteModule,
  type SqliteStatement,
} from '../db/sqlite-storage';
import {
  DAY_S,
  HOUR_S,
  hourStart,
  localDate,
  localDateStart,
  localDayStart,
  localTimestamp,
  MINUTE_S,
  nextLocalDayStart,
  QUARTER_S,
  quarterStart,
} from '../db/time';
import type { Aggregate, AggregateLevel, SignalKind } from '../db/types';
import { HEAP_KEY } from '../diag/mem-line';
import { defaultLoadSqlite } from '../diag/self-test';
import { EMPTY_TOP_PCT, RISE_PCT } from '../ems/battery-watch';
import { rollupAll, summarizeQuarter } from '../recorder/summarize';
import { META, Summarizer } from '../recorder/summarizer';
import {
  aliasLookup,
  parseAliases,
  SIGNAL_ALIASES_META,
} from '../report/alias';
import type { Merge, Merged, MergeFirst, MergeOpts } from './inside';
import { mergedNotes } from './notes';
import { inParts, Pace } from './pace';
import type { BackupHole } from './types';

/**
 * 0.7.2: the days of a back-up and the days of now in one database.
 *
 * One rule: the back-up is the base (its own copy, the work file). Of the
 * database of now every quarter comes in that the back-up has not, or has with
 * fewer minutes. A quarter comes whole from one side. Hours, days and all that
 * was worked out per day is worked out again from there, by the app itself.
 *
 * Done twice. First everything, while the app goes on; at the start of the app
 * the last part (`sinceS`): the hours that were not closed yet when the first
 * part began. That one is one transaction: all of it or nothing, so it may be
 * stopped anywhere and done again.
 *
 * The database of now is only read: it is attached read-only.
 */

/** No measurement is older (epoch s): a clock that was wrong at a start. */
export const FIRST_S = Date.UTC(2020, 0, 1) / 1000;
/** So far back it is looked since when the battery is empty (s). */
const LOOK_BACK_S = 60 * DAY_S;
/** A hole that is worth telling (s): not the minute of a restart. */
const HOLE_S = 5 * MINUTE_S;
/** The comparison with the plan is worked out again so far back (shadow.ts). */
const COMPARED_S = 14 * DAY_S + 2 * HOUR_S;
/** [S] An empty battery: further back than this makes no difference. */
const EMPTY_S = 3 * DAY_S;

/** From (inclusive) and to (exclusive), epoch seconds; whole quarters. */
export type Stretch = [number, number];
type Row = Record<string, unknown>;

const num = (x: unknown): number | null =>
  x === null || x === undefined || !Number.isFinite(Number(x))
    ? null
    : Number(x);
const text = (x: unknown): string | null =>
  x === null || x === undefined ? null : String(x);

export const sqliteModule = (): SqliteModule =>
  defaultLoadSqlite().module as unknown as SqliteModule;

/**
 * Per day what the app works out from the quarters (source, or source|key).
 * `again`: not brought along, it fills the missing days by itself. `until`: the
 * rows of now count until it did (`mg`). `older`: it goes back two weeks; what
 * is older comes along.
 */
const PER_DAY: Readonly<Record<string, 'again' | 'until' | 'older'>> = {
  'report:day': 'until',
  'energy:day': 'until',
  'balance:day': 'again',
  'battery:eff': 'again',
  'ems:peaks': 'again',
  'ems:strat': 'again',
  'ems:eval|day': 'older',
};
const perDay = (source: string, key: string) =>
  PER_DAY[source] ?? PER_DAY[`${source}|${key}`];
/** The same in SQL, for a table `c`. */
const PER_DAY_SQL = Object.keys(PER_DAY)
  .map(x => x.split('|'))
  .map(([source, key]) =>
    key === undefined
      ? `c.source = '${source}'`
      : `(c.source = '${source}' AND c.key = '${key}')`
  )
  .join(' OR ');

const COLUMNS = 'n, mean, min, max, first, last, delta, rise';

/** Read-only where SQLite can; the same file either way. */
function attach(db: SqliteDatabase, file: string): void {
  const quoted = (name: string): string => `'${name.replace(/'/g, "''")}'`;
  try {
    const url = `${pathToFileURL(file).href}?mode=ro`;
    db.exec(`ATTACH DATABASE ${quoted(url)} AS nu`);
  } catch {
    // An older Node does not know file names with options.
    db.exec(`ATTACH DATABASE ${quoted(file)} AS nu`);
  }
}

/** One of the two databases of one connection: the work file, or now. */
class Side {
  /** From the first to the last quarter in which something was measured. */
  readonly span: { from: number; to: number } | null;
  /** Up to here (epoch s) the quarters are summarised. */
  readonly next: number;
  private readonly heap: number;
  private readonly ofQuarter: SqliteStatement;
  private readonly most: SqliteStatement;
  private readonly inQuarter: SqliteStatement;
  private readonly ofDay: SqliteStatement;

  constructor(
    private readonly db: SqliteDatabase,
    readonly name: 'main' | 'nu',
    nowS: number
  ) {
    const edge = (what: 'min' | 'max', table: string): number | null =>
      num(
        (
          db
            .prepare(
              `SELECT ${what}(ts) AS t FROM ${name}.${table} WHERE ts >= ? AND ts <= ?`
            )
            .get(FIRST_S, nowS) as Row
        ).t
      );
    const known = (xs: Array<number | null>): number[] =>
      xs.filter(x => x !== null).map(quarterStart);
    const from = known([edge('min', 'quarter'), edge('min', 'minute')]);
    const to = known([edge('max', 'quarter'), edge('max', 'minute')]);
    this.span =
      from.length === 0
        ? null
        : { from: Math.min(...from), to: Math.max(...to) + QUARTER_S };
    this.next = num(this.note(META.quarterNext)) ?? 0;
    const heap = db
      .prepare(`SELECT id FROM ${name}.signal WHERE key = ?`)
      .get(HEAP_KEY) as Row | undefined;
    this.heap = num(heap?.id) ?? -1;
    this.ofQuarter = db.prepare(
      `SELECT n FROM ${name}.quarter WHERE ts = ? AND signal_id = ?`
    );
    this.most = db.prepare(
      `SELECT max(n) AS n FROM ${name}.quarter WHERE ts = ?`
    );
    this.inQuarter = db.prepare(
      `SELECT count(*) AS n FROM ${name}.minute WHERE ts >= ? AND ts < ?`
    );
    this.ofDay = db.prepare(
      `SELECT ${COLUMNS} FROM ${name}.day WHERE ts = ? AND signal_id = ?`
    );
  }

  note(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM ${this.name}.meta WHERE key = ?`)
      .get(key) as Row | undefined;
    return text(row?.value);
  }

  /**
   * Minutes measured in a quarter: the minutes themselves, for as long as they
   * are kept, and in its summary the app's own value, that is there every
   * minute. With neither the value that was there most.
   */
  minutes(q: number): number {
    const n = num((this.inQuarter.get(q, q + QUARTER_S) as Row).n)!;
    const own = this.ofQuarter.get(q, this.heap) as Row | undefined;
    const most = Math.max(n, num(own?.n) ?? 0);
    return most > 0 ? most : (num((this.most.get(q) as Row).n) ?? 0);
  }

  /** The app's own value over the day that begins here; null: none does. */
  day(dayS: number): string | null {
    const row = this.ofDay.get(dayS, this.heap);
    return row === undefined ? null : JSON.stringify(row);
  }

  /** The first or the last minute in a stretch. */
  minute(what: 'min' | 'max', from: number, to: number): number | null {
    const row = this.db
      .prepare(
        `SELECT ${what}(ts) AS t FROM ${this.name}.minute WHERE ts >= ? AND ts < ?`
      )
      .get(from, to) as Row;
    return num(row.t);
  }
}

interface Compared {
  /** The quarters of now that come in. */
  take: Stretch[];
  /** The back-up has something that now has not, or less of. */
  adds: boolean;
}

/** Who has which quarter, from `sinceS` on. */
async function compare(
  then: Side,
  now: Side,
  sinceS: number,
  zone: string,
  pace: Pace
): Promise<Compared> {
  const take: Stretch[] = [];
  const add = (from: number, to: number): void => {
    const last = take.at(-1);
    if (last !== undefined && last[1] === from) last[1] = to;
    else take.push([from, to]);
  };
  const { span: a } = then;
  const { span: b } = now;
  if (a === null || b === null) return { take, adds: a !== null };
  // One quarter from before now, or after it, is enough to know that.
  let adds = a.from < b.from || a.to > b.to;
  let q = Math.max(sinceS, b.from);
  while (q < Math.min(a.to, b.to)) {
    // A day that both have measured alike to the last figure is the same day.
    const day = then.day(q);
    if (day !== null && day === now.day(q)) {
      q = nextLocalDayStart(q, zone);
      await pace.step();
      continue;
    }
    const x = then.minutes(q);
    const y = now.minutes(q);
    // As much, but not closed yet: now goes on with it.
    if (y > x || (y > 0 && y === x && q >= then.next)) add(q, q + QUARTER_S);
    else if (x > y) adds = true;
    q += QUARTER_S;
    await pace.step();
  }
  const rest = Math.max(sinceS, b.from, a.to);
  if (rest < b.to) add(rest, b.to);
  return { take, adds };
}

/** From the last minute of the back-up to the first one of now after it. */
function holeOf(
  then: Side,
  now: Side,
  take: readonly Stretch[],
  zone: string
): BackupHole | null {
  // It has something that now has not: so it is not empty.
  const { to } = then.span!;
  const last = then.minute('max', to - QUARTER_S, to);
  const from = last === null ? to : last + MINUTE_S;
  const next = take.find(([, end]) => end > from);
  if (next === undefined) return null;
  const at = Math.max(next[0], from);
  const first = now.minute('min', at, next[1]) ?? at;
  const clock = (s: number): string => localTimestamp(s, zone).slice(0, 16);
  return first - from < HOLE_S ? null : { from: clock(from), to: clock(first) };
}

/**
 * The last quarter of the back-up is not over and would stay its own: the app
 * would go on in it, with a counter that began at 0 meanwhile.
 */
function waitsFor(then: Side, now: Side, nowS: number): boolean {
  if (then.span === null || quarterStart(nowS) >= then.span.to) return false;
  const q = then.span.to - QUARTER_S;
  return then.minutes(q) >= now.minutes(q);
}

/** Opens both, and closes them again whatever happens. */
async function withBoth<T>(
  workFile: string,
  nowFile: string,
  safe: boolean,
  work: (storage: SqliteStorage) => Promise<T>
): Promise<T> {
  const storage = new SqliteStorage(
    sqliteModule(),
    workFile,
    safe ? 'disk' : 'memory'
  );
  try {
    const db = storage.connection();
    db.exec('PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF');
    attach(db, nowFile);
    return await work(storage);
  } finally {
    storage.close();
  }
}

/** What the page tells before it begins. */
export interface Look {
  /** False: every day of the back-up is there already. */
  adds: boolean;
  hole: BackupHole | null;
}

/** What putting this back-up back would bring. Changes nothing of either. */
export const lookAt = (
  workFile: string,
  nowFile: string,
  o: Pick<MergeOpts, 'zone' | 'nowS' | 'breathe'>
): Promise<Look> =>
  withBoth(workFile, nowFile, false, async storage => {
    const db = storage.connection();
    const then = new Side(db, 'main', o.nowS);
    const now = new Side(db, 'nu', o.nowS);
    const { take, adds } = await compare(
      then,
      now,
      0,
      o.zone,
      new Pace(o.breathe)
    );
    return {
      adds,
      hole: adds ? holeOf(then, now, take, o.zone) : null,
    };
  });

export const merge: Merge = (workFile, nowFile, o) =>
  withBoth(workFile, nowFile, o.safe, storage =>
    new Merging(storage, o, new Pace(o.breathe)).run()
  );

/** The signals of now, in the numbers of the work file. */
interface Numbers {
  of: Map<number, number>;
  /**
   * Those of the back-up itself, with until when (epoch s) now knows more of
   * them: when now began to measure earlier, up to where the back-up did.
   */
  own: ReadonlyMap<number, number>;
  /** Of a signal that was merged away: a new number, never given out. */
  orNew: (id: number) => number;
  top: () => number;
}

class Merging {
  private readonly db: SqliteDatabase;
  /** The last part, at the start of the app: all of it or nothing. */
  private readonly last: boolean;

  constructor(
    private readonly work: SqliteStorage,
    private readonly o: MergeOpts,
    private readonly pace: Pace
  ) {
    this.db = work.connection();
    this.last = o.sinceS > 0;
  }

  async run(): Promise<Merged> {
    const { o, db, pace } = this;
    const now = new Side(db, 'nu', o.nowS);
    const before = new Side(db, 'main', o.nowS);
    if (!this.last) {
      const { take, adds } = await compare(before, now, 0, o.zone, pace);
      if (!adds) return { did: 'same' };
      const end = before.span!.to;
      if (waitsFor(before, now, o.nowS)) return { did: 'wait', tillS: end };
      this.o.step?.(5);
      const hole = holeOf(before, now, take, o.zone);
      await this.closeOwn(Math.max(now.span?.from ?? 0, end));
      return this.bring(new Side(db, 'main', o.nowS), now, hole);
    }
    // Stopped in between, by an error or by Homey: SQLite takes all of it back,
    // when the file is closed or the next time it is opened.
    db.exec('BEGIN');
    const merged = await this.bring(before, now, null);
    db.exec('COMMIT');
    return merged;
  }

  /**
   * One write to the file for many rows; the last part is one as a whole. The
   * file of the first part is thrown away when it stops halfway.
   */
  private part(work: () => void): void {
    if (!this.last) this.db.exec('BEGIN');
    work();
    if (!this.last) this.db.exec('COMMIT');
  }

  /**
   * The back-up stopped in the middle of a quarter: the app's own summarizer
   * finishes that quarter, its hour and its day, as if time went on until now
   * begins and nothing was measured.
   */
  private async closeOwn(untilS: number): Promise<void> {
    const summarizer = new Summarizer(this.work, () => this.o.zone);
    const at = (): string =>
      [META.quarterNext, META.hourNext, META.dayNext]
        .map(key => this.work.getMeta(key))
        .join();
    // A few days per run; until it has nothing to do any more.
    for (let was = ''; was !== at();) {
      was = at();
      summarizer.run(untilS);
      await this.pace.step();
    }
  }

  private async bring(
    then: Side,
    now: Side,
    hole: BackupHole | null
  ): Promise<Merged> {
    const { o, pace } = this;
    const since = quarterStart(o.sinceS);
    const { take } = await compare(then, now, since, o.zone, pace);
    const numbers = this.signals(take);
    const end = o.first?.backTo ?? then.span!.to;

    await this.rows(take);
    const anew = this.repairedSignals();
    for (const [q] of take) await this.joined(q, now, anew);

    const next = this.nextOf(take, then, now);
    await this.sums(take, next);
    o.step?.(70);

    const firstDay = take.length === 0 ? null : localDate(take[0]![0], o.zone);
    if (firstDay !== null) await this.days(firstDay, take, now, numbers);
    await this.texts();
    o.step?.(85);
    const oldRows = await this.history(end, numbers.own);
    await this.trim(next.quarter);
    o.step?.(95);

    const notes = mergedNotes({
      then: key => then.note(key),
      now: key => now.note(key),
      choice: o.settings,
      nowS: o.nowS,
      last: this.last,
      firstDay,
      apart: now.span !== null && now.span.from >= end,
      emptyS: this.emptySince(next.quarter),
      signal: id => numbers.of.get(id) ?? null,
      signalOrNew: numbers.orNew,
      top: numbers.top,
      // The counters of a meter that was paired again begin anew there.
      breaks: new Map([...anew].map(id => [id, this.seamAt(end, then, now)])),
      next,
    });
    this.part(() => {
      const put = this.db.prepare(
        'INSERT OR REPLACE INTO main.meta (key, value) VALUES (?, ?)'
      );
      const drop = this.db.prepare('DELETE FROM main.meta WHERE key = ?');
      for (const [key, value] of notes) {
        if (value === null) drop.run(key);
        else put.run(key, value);
      }
    });
    o.step?.(100);
    const first: MergeFirst = {
      joinS: o.first?.joinS ?? take.at(-1)?.[0] ?? null,
      oldRows,
      backTo: end,
    };
    return { did: 'merged', first, firstDay, hole };
  }

  /**
   * Known ones by their name (device and value), new ones get a number that was
   * never used. A new one only when something of it comes in: it was recorded
   * in these quarters, or Homey's own history of it is there.
   */
  private signals(take: readonly Stretch[]): Numbers {
    const { db } = this;
    const mine = db
      .prepare('SELECT id, key, first_seen AS seen FROM main.signal')
      .all() as Array<{ id: number; key: string; seen: number }>;
    const byKey = new Map(mine.map(s => [s.key, Number(s.id)]));
    const began = new Map(mine.map(s => [Number(s.id), Number(s.seen)]));
    const own = new Map(mine.map(s => [Number(s.id), 0]));
    let top =
      nextSignalId(byKey.values(), this.work.getMeta(SIGNAL_TOP_META)) - 1;
    const of = new Map<number, number>();
    // When it was last seen is written down once an hour.
    const sinceS = (take[0]?.[0] ?? Infinity) - 2 * HOUR_S;
    /** Those with history of Homey; only asked for one that is long gone. */
    let old: Set<number> | null = null;
    const hasHistory = (id: number): boolean => {
      old ??= new Set(
        (
          db
            .prepare('SELECT DISTINCT signal_id AS id FROM nu.insights')
            .all() as Row[]
        ).map(r => Number(r.id))
      );
      return old.has(id);
    };
    this.part(() => {
      const known = db.prepare(
        'UPDATE main.signal SET device_name = ?, title = ?, units = ?, kind = ?, first_seen = min(first_seen, ?), last_seen = max(last_seen, ?) WHERE id = ?'
      );
      const add = db.prepare(
        'INSERT INTO main.signal (id, key, device_id, capability, device_name, title, units, kind, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const s of db
        .prepare('SELECT * FROM nu.signal ORDER BY id')
        .all() as Row[]) {
        const key = String(s.key);
        const here = byKey.get(key);
        const says = [s.device_name, s.title, s.units, s.kind];
        const seen = [Number(s.first_seen), Number(s.last_seen)];
        if (here !== undefined) {
          of.set(Number(s.id), here);
          if (seen[0]! < began.get(here)!) own.set(here, began.get(here)!);
          known.run(...says, ...seen, here);
        } else if (seen[1]! >= sinceS || hasHistory(Number(s.id))) {
          of.set(Number(s.id), ++top);
          add.run(top, key, s.device_id, s.capability, ...says, ...seen);
        }
      }
    });
    db.exec(
      'CREATE TEMP TABLE sig (old INTEGER PRIMARY KEY, new INTEGER NOT NULL)'
    );
    const put = db.prepare('INSERT INTO temp.sig (old, new) VALUES (?, ?)');
    for (const [old, id] of of) put.run(old, id);
    return {
      of,
      own,
      orNew: id => {
        const here = of.get(id) ?? ++top;
        of.set(id, here);
        return here;
      },
      top: () => top,
    };
  }

  /**
   * The quarter in which now goes on from the back-up: the one after its last;
   * or that last one itself, when now has more minutes of it.
   */
  private seamAt(end: number, then: Side, now: Side): number {
    const q = end - QUARTER_S;
    const last = now.minute('max', q, end);
    return last !== null && last === then.minute('max', q, end) ? q : end;
  }

  /** The signals of the devices that were paired again. */
  private repairedSignals(): Set<number> {
    const devices = new Set(this.o.repaired);
    const rows = this.db
      .prepare('SELECT id, device_id FROM main.signal')
      .all() as Row[];
    return new Set(
      rows.filter(r => devices.has(String(r.device_id))).map(r => Number(r.id))
    );
  }

  /** 1. The measurements: these quarters, whole, in the place of any there. */
  private async rows(take: readonly Stretch[]): Promise<void> {
    const { db } = this;
    const tables = [
      [
        'minute',
        'INSERT OR REPLACE INTO main.minute (ts, ok, failed) SELECT ts, ok, failed FROM nu.minute WHERE ts >= ? AND ts < ?',
      ],
      [
        'raw',
        'INSERT OR REPLACE INTO main.raw (ts, signal_id, value) SELECT r.ts, s.new, r.value FROM nu.raw r JOIN temp.sig s ON s.old = r.signal_id WHERE r.ts >= ? AND r.ts < ?',
      ],
      [
        'quarter',
        `INSERT OR REPLACE INTO main.quarter (ts, signal_id, ${COLUMNS}) SELECT r.ts, s.new, ${COLUMNS.split(
          ', '
        )
          .map(c => `r.${c}`)
          .join(
            ', '
          )} FROM nu.quarter r JOIN temp.sig s ON s.old = r.signal_id WHERE r.ts >= ? AND r.ts < ?`,
      ],
    ].map(([table, add]) => ({
      gone: db.prepare(`DELETE FROM main.${table} WHERE ts >= ? AND ts < ?`),
      add: db.prepare(add!),
    }));
    const all = take.reduce((n, [from, to]) => n + to - from, 0);
    let done = 0;
    for (const [from, to] of take) {
      await inParts(
        this.pace,
        {
          from,
          to,
          first: 4 * QUARTER_S,
          least: QUARTER_S,
          most: 24 * QUARTER_S,
        },
        (a, b) => {
          this.part(() => {
            for (const t of tables) {
              t.gone.run(a, b);
              t.add.run(a, b);
            }
          });
          done += b - a;
          this.o.step?.(5 + Math.round((55 * done) / all));
        }
      );
    }
  }

  /**
   * The first quarter of a stretch of now: when it follows directly on one of
   * the back-up it is made again from its minutes. The meters of the house went
   * on counting, so they go on from their last reading. Those that were paired
   * again began at 0: they only go on from a reading of now itself. One that
   * does not follow on the back-up stays what it was.
   */
  private async joined(
    q: number,
    now: Side,
    anew: ReadonlySet<number>
  ): Promise<void> {
    const { work } = this;
    const minutes = work.readMinutes(q, q + QUARTER_S).map(m => m.ts);
    // Not closed yet: the app does it, with `signal_breaks`. Or some of its
    // minutes went away with age: then it stays as it was summarised.
    if (q >= now.next || minutes.length < now.minutes(q)) return;
    const before = work.readAggregates('quarter', q - QUARTER_S, q);
    const ofNow = new Map(
      (
        this.db
          .prepare(
            'SELECT s.new AS id, q.last FROM nu.quarter q JOIN temp.sig s ON s.old = q.signal_id WHERE q.ts = ?'
          )
          .all(q - QUARTER_S) as Row[]
      ).map(r => [Number(r.id), num(r.last)])
    );
    const kinds = this.db
      .prepare('SELECT id, kind FROM main.signal')
      .all() as Row[];
    this.write(
      'quarter',
      summarizeQuarter({
        ts: q,
        minutes,
        raw: work.readRaw(q, q + QUARTER_S),
        kinds: new Map(kinds.map(s => [Number(s.id), s.kind as SignalKind])),
        previous: new Map(
          before
            .filter(
              a => !anew.has(a.signalId) || ofNow.get(a.signalId) === a.last
            )
            .map(a => [a.signalId, a.last])
        ),
      })
    );
    await this.pace.step();
  }

  /** From here on nothing is summarised: the app goes on from there. */
  private nextOf(
    take: readonly Stretch[],
    then: Side,
    now: Side
  ): { quarter: number; hour: number; day: number } {
    const open = take.find(([, to]) => to > now.next);
    const quarter =
      open === undefined
        ? Math.max(then.next, now.next)
        : Math.max(open[0], now.next);
    const hour = hourStart(quarter);
    return { quarter, hour, day: localDayStart(hour, this.o.zone) };
  }

  /**
   * 2. Hours and days that hold something of now, from the quarters again; and
   * those of the back-up itself that were still open. In the first part nothing
   * may have come in yet (put back in the first minute): then the last hour of
   * the back-up is only over in the last part.
   */
  private async sums(
    take: readonly Stretch[],
    next: { hour: number; day: number }
  ): Promise<void> {
    const { work, db, o } = this;
    const again = (
      from: AggregateLevel,
      level: AggregateLevel,
      ts: number,
      end: number
    ): void => {
      const rows = work.readAggregates(from, ts, end);
      this.part(() => {
        db.prepare(`DELETE FROM main.${level} WHERE ts = ?`).run(ts);
        this.write(level, rollupAll(ts, rows));
      });
    };
    const open = num(work.getMeta(META.hourNext)) ?? Infinity;
    const hours = new Set<number>();
    for (const [from, to] of [...take, [open, Infinity]]) {
      for (let h = hourStart(from!); h < to! && h < next.hour; h += HOUR_S) {
        hours.add(h);
      }
    }
    const days = new Set<number>();
    for (const h of hours) {
      again('quarter', 'hour', h, h + HOUR_S);
      days.add(localDayStart(h, o.zone));
      await this.pace.step();
    }
    for (const d of days) {
      again('hour', 'day', d, nextLocalDayStart(d, o.zone));
      await this.pace.step();
    }
    // An hour or a day that goes on in now is not closed any more.
    this.part(() => {
      db.prepare('DELETE FROM main.hour WHERE ts >= ?').run(next.hour);
      db.prepare('DELETE FROM main.day WHERE ts >= ?').run(next.day);
    });
  }

  private write(level: AggregateLevel, rows: readonly Aggregate[]): void {
    const add = this.db.prepare(
      `INSERT OR REPLACE INTO main.${level} (ts, signal_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const a of rows) {
      add.run(
        a.ts,
        a.signalId,
        a.n,
        a.mean,
        a.min,
        a.max,
        a.first,
        a.last,
        a.delta,
        a.rise
      );
    }
  }

  /** The kinds of rows per day in one of the two, by source and key. */
  private kindsIn(name: 'main' | 'nu'): Array<[string, string]> {
    const next = this.db.prepare(
      `SELECT key, source FROM ${name}.context WHERE (key, source) > (?, ?) ORDER BY key, source LIMIT 1`
    );
    const out: Array<[string, string]> = [];
    let [key, source] = ['', ''];
    for (;;) {
      const row = next.get(key, source) as Row | undefined;
      if (row === undefined) return out;
      [key, source] = [String(row.key), String(row.source)];
      if (perDay(source, key) !== undefined) out.push([source, key]);
    }
  }

  /**
   * 3. What was worked out per day, from the first day that got something. A
   * day after it of which now has nothing keeps the row of the back-up: the app
   * does not go back far enough for all of them.
   */
  private async days(
    firstDay: string,
    take: readonly Stretch[],
    now: Side,
    numbers: Numbers
  ): Promise<void> {
    const { db, o } = this;
    const got = new Set<string>();
    for (const [from, to] of take) {
      for (let d = from; d < to; d = nextLocalDayStart(d, o.zone)) {
        got.add(localDate(d, o.zone));
      }
    }
    const today = localDate(o.nowS, o.zone);
    const compared = localDate(o.nowS - COMPARED_S, o.zone);
    const fromS = localDateStart(firstDay, o.zone) ?? 0;
    const alias = aliasLookup(parseAliases(now.note(SIGNAL_ALIASES_META)));
    const read = (value: unknown): Row | null => {
      try {
        return JSON.parse(String(value)) as Row | null;
      } catch {
        return null;
      }
    };
    const rowsOf = (name: 'main' | 'nu') =>
      db.prepare(
        `SELECT rowid AS id, ts, value FROM ${name}.context WHERE source = ? AND key = ? AND ts >= ? ORDER BY ts, rowid`
      );
    const mine = rowsOf('main');
    const theirs = rowsOf('nu');
    const gone = db.prepare('DELETE FROM main.context WHERE rowid = ?');
    const add = db.prepare(
      'INSERT INTO main.context (ts, source, key, value) VALUES (?, ?, ?, ?)'
    );
    const kinds = new Map(
      [...this.kindsIn('main'), ...this.kindsIn('nu')].map(k => [
        k.join('|'),
        k,
      ])
    );
    for (const [source, key] of kinds.values()) {
      const how = perDay(source, key)!;
      const stays = new Set<string>();
      this.part(() => {
        for (const r of mine.all(source, key, fromS) as Row[]) {
          const date = read(r.value)?.date;
          if (typeof date !== 'string') gone.run(r.id);
          else if (date < firstDay) continue;
          else if (got.has(date) || (how === 'older' && date >= compared)) {
            gone.run(r.id);
          } else stays.add(date);
        }
        if (how === 'again') return;
        for (const r of theirs.all(source, key, fromS) as Row[]) {
          const v = read(r.value);
          const date = v?.date;
          if (
            v === null ||
            typeof date !== 'string' ||
            date < firstDay ||
            date >= today ||
            stays.has(date) ||
            (how === 'older' && date >= compared)
          ) {
            continue;
          }
          let value = text(r.value);
          if (how === 'until') {
            if (source === 'report:day' && Array.isArray(v.u)) {
              const { v: version } = v as { v?: number };
              v.u = (v.u as Array<[number, ...unknown[]]>).map(
                ([id, ...use]) => [
                  numbers.orNew(alias(id, date, version) ?? id),
                  ...use,
                ]
              );
            }
            v.mg = 1;
            value = JSON.stringify(v);
          }
          add.run(r.ts, source, key, value);
        }
      });
      await this.pace.step();
    }
  }

  /**
   * 4. All that was seen, chosen or planned at a moment: of both. A row that
   * stands there precisely so does not come in once more.
   */
  private async texts(): Promise<void> {
    const { db, o } = this;
    // The last part: two days further back, for rows that carry an older time.
    const sinceS = o.sinceS - 2 * DAY_S;
    const copies: Array<[string, string]> = [
      [
        'context',
        `INSERT INTO main.context (ts, source, key, value) SELECT c.ts, c.source, c.key, c.value FROM nu.context c WHERE c.rowid > ? AND c.rowid <= ? AND c.ts >= ? AND NOT (${PER_DAY_SQL}) AND NOT EXISTS (SELECT 1 FROM main.context w WHERE w.key = c.key AND w.source = c.source AND w.ts = c.ts AND w.value IS c.value) ORDER BY c.rowid`,
      ],
      [
        'event',
        'INSERT INTO main.event (ts, kind, text, data) SELECT c.ts, c.kind, c.text, c.data FROM nu.event c WHERE c.rowid > ? AND c.rowid <= ? AND c.ts >= ? AND NOT EXISTS (SELECT 1 FROM main.event w WHERE w.ts = c.ts AND w.kind = c.kind AND w.text = c.text AND w.data IS c.data) ORDER BY c.rowid',
      ],
    ];
    // Two questions: asked together SQLite reads the whole table.
    const edge = (sql: string): number =>
      Number((db.prepare(sql).get() as Row).id);
    for (const [table, sql] of copies) {
      const from = edge(
        `SELECT min(rowid) AS id FROM nu.${table}${this.last ? ` WHERE ts >= ${sinceS}` : ''}`
      );
      const to = edge(`SELECT max(rowid) AS id FROM nu.${table}`);
      const add = db.prepare(sql);
      await inParts(
        this.pace,
        {
          from: from - 1,
          to,
          first: 2000,
          least: 500,
          most: 20_000,
        },
        (a, b) => this.part(() => void add.run(a, b, sinceS))
      );
    }
  }

  /**
   * 5. Homey's own history from before the app: of a value that the back-up
   * knows only what is after its end, for the hole, and what is of before it
   * when now began to measure earlier; of a new one all of it.
   */
  private async history(
    end: number,
    own: ReadonlyMap<number, number>
  ): Promise<number> {
    const { db, o } = this;
    const edge = (what: 'min' | 'max'): number | null =>
      num(
        (db.prepare(`SELECT ${what}(ts) AS t FROM nu.insights`).get() as Row).t
      );
    const from = edge('min') ?? 0;
    const to = (edge('max') ?? -1) + 1;
    const count = db.prepare(
      'SELECT count(*) AS n FROM nu.insights WHERE ts >= ? AND ts < ?'
    );
    const rowsIn = (a: number, b: number): number =>
      Number((count.get(a, b) as Row).n);
    // At the start of the app: nothing came in since the first part.
    if (this.last && rowsIn(from, to) === o.first?.oldRows) {
      return o.first.oldRows;
    }
    db.exec(
      'CREATE TEMP TABLE knew (id INTEGER PRIMARY KEY, until INTEGER NOT NULL)'
    );
    if (this.last) {
      // The new ones of the first part are in the work file by now as well.
      db.prepare(
        'INSERT INTO temp.knew SELECT id, 0 FROM main.signal WHERE first_seen < ?'
      ).run(end);
    } else {
      const put = db.prepare('INSERT INTO temp.knew (id, until) VALUES (?, ?)');
      for (const [id, until] of own) put.run(id, until);
    }
    let rows = 0;
    const add = db.prepare(
      'INSERT OR IGNORE INTO main.insights (ts, signal_id, res, value) SELECT i.ts, s.new, i.res, i.value FROM nu.insights i JOIN temp.sig s ON s.old = i.signal_id LEFT JOIN temp.knew k ON k.id = s.new WHERE i.ts >= ? AND i.ts < ? AND (k.id IS NULL OR i.ts >= ? OR i.ts < k.until)'
    );
    await inParts(
      this.pace,
      { from, to, first: DAY_S, least: HOUR_S, most: 30 * DAY_S },
      (a, b) => {
        this.part(() => void add.run(a, b, end));
        rows += rowsIn(a, b);
      }
    );
    return rows;
  }

  /**
   * 5b. Minutes that are past the days they are kept: here, in parts. The app
   * would throw them away in one go in the first night, and stand still.
   */
  private async trim(closedS: number): Promise<void> {
    const { db, o } = this;
    const before = Math.min(o.nowS - o.rawDays * DAY_S, closedS);
    const oldest = db
      .prepare(
        'SELECT min((SELECT min(ts) FROM main.raw), (SELECT min(ts) FROM main.minute)) AS t'
      )
      .get() as Row;
    const gone = ['raw', 'minute'].map(table =>
      db.prepare(`DELETE FROM main.${table} WHERE ts >= ? AND ts < ?`)
    );
    await inParts(
      this.pace,
      {
        from: num(oldest.t) ?? before,
        to: before,
        first: QUARTER_S,
        least: QUARTER_S,
        most: DAY_S,
      },
      (a, b) => this.part(() => gone.forEach(g => g.run(a, b)))
    );
  }

  /**
   * [S] Since when the battery of the plan is empty, from the charge that was
   * measured (epoch s), as the app itself counts it (`battery-watch.ts`): from
   * the first quarter with EMPTY_TOP_PCT or less, after the last one with
   * RISE_PCT more than that. A hole says nothing and does not end it: empty
   * before it and after it is empty all the time. Null: it is not empty. Not
   * further back than LOOK_BACK_S: at the start of the app nothing rests.
   */
  private emptySince(openS: number): number | null {
    const { db, o } = this;
    const id = num(
      (
        db
          .prepare('SELECT id FROM main.signal WHERE key = ?')
          .get(`${o.battery}/measure_battery`) as Row | undefined
      )?.id
    );
    if (id === null) return null;
    let since: number | null = null;
    /** Goes back one period; false: it was not empty then. */
    const look = (ts: number, row: Row): boolean => {
      const high = num(row.max);
      if (high === null) return true;
      if (high >= EMPTY_TOP_PCT + RISE_PCT) return false;
      if (num(row.min)! <= EMPTY_TOP_PCT) since = ts;
      return true;
    };
    const now = db
      .prepare(
        'SELECT min(value) AS min, max(value) AS max FROM main.raw WHERE signal_id = ? AND ts >= ?'
      )
      .get(id, openS) as Row;
    if (!look(openS, now)) return null;
    const one = db.prepare(
      'SELECT min, max FROM main.quarter WHERE ts = ? AND signal_id = ?'
    );
    const before = db.prepare(
      'SELECT max(ts) AS t FROM main.quarter WHERE ts < ?'
    );
    let q = openS;
    for (;;) {
      q = num((before.get(q) as Row).t) ?? 0;
      if (o.nowS - q > LOOK_BACK_S || o.nowS - (since ?? o.nowS) > EMPTY_S) {
        break;
      }
      const row = one.get(q, id) as Row | undefined;
      if (row !== undefined && !look(q, row)) break;
    }
    return since;
  }
}

/**
 * Where the last part begins (epoch s), asked before the first part does: the
 * hour of the first quarter that is not closed yet. Never the moment of the
 * tap: a quarter that was over but not closed yet would be gone for good.
 */
export function sinceOf(
  now: { getMeta(key: string): string | null },
  nowS: number
): number {
  const next = num(now.getMeta(META.quarterNext));
  return hourStart(Math.min(nowS, next ?? nowS));
}
