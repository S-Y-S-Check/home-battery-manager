import { statSync } from 'node:fs';
import path from 'node:path';
import {
  combineAggregates,
  firstRowS,
  keepsOldId,
  nextSignalId,
  SIGNAL_TOP_META,
  type CutCounts,
  type MergeCounts,
  type MergeTarget,
  type Span,
} from './merge';
import type {
  Aggregate,
  AggregateLevel,
  ContextRow,
  EventRow,
  InsightsRow,
  MinuteRow,
  RawRow,
  SignalDef,
  SignalKind,
  SignalRow,
  Storage,
  StorageStats,
} from './types';

/**
 * Layer 1: SQLite through Node's built-in `node:sqlite` (measured on Homey
 * Self-hosted Server 29-11-2026: Node 22.23.5, SQLite 3.54.1). No native
 * module, so nothing to compile per Homey model.
 *
 * Synchronous by design (`DatabaseSync`): one minute of the recorder is a
 * few dozen rows in one transaction, far below what would hold up the app.
 */

export interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  /** Row by row (`node:sqlite` from Node 22.13); absent on older ones. */
  iterate?(...params: unknown[]): Iterable<unknown>;
  /** Rows as arrays, not objects (Node 22.16); absent on older ones. */
  setReturnArrays?(enabled: boolean): void;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export interface SqliteModule {
  DatabaseSync: new (
    location: string,
    options?: { readOnly?: boolean }
  ) => SqliteDatabase;
  /**
   * 0.7.2: copies an open database to a file, a few pages at a time, while it
   * is written to. Node 22.16; absent on older ones.
   */
  backup?(
    source: SqliteDatabase,
    path: string,
    options?: { rate?: number }
  ): Promise<number>;
}

/**
 * 0.7.2: what guards a file against a stop in the middle of a write. `wal`: the
 * database of the app. `disk`: as safe, and all of it in the one file, so that
 * can get another name (a back-up that is put back). `memory`: nothing does: a
 * file that is thrown away then.
 */
export type SqliteGuard = 'wal' | 'disk' | 'memory';

export const SQLITE_SCHEMA_VERSION = 1;

const AGGREGATE_COLUMNS =
  'ts INTEGER NOT NULL, signal_id INTEGER NOT NULL, n INTEGER NOT NULL, ' +
  'mean REAL, min REAL, max REAL, first REAL, last REAL, delta REAL, rise REAL, ' +
  'PRIMARY KEY (ts, signal_id)';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS signal (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  device_name TEXT NOT NULL,
  title TEXT NOT NULL,
  units TEXT,
  kind TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS minute (ts INTEGER PRIMARY KEY, ok INTEGER NOT NULL, failed INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS raw (
  ts INTEGER NOT NULL, signal_id INTEGER NOT NULL, value REAL,
  PRIMARY KEY (ts, signal_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS quarter (${AGGREGATE_COLUMNS}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hour (${AGGREGATE_COLUMNS}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS day (${AGGREGATE_COLUMNS}) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS context (ts INTEGER NOT NULL, source TEXT NOT NULL, key TEXT NOT NULL, value TEXT);
CREATE INDEX IF NOT EXISTS context_ts ON context (ts);
CREATE TABLE IF NOT EXISTS event (ts INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT);
CREATE TABLE IF NOT EXISTS insights (
  ts INTEGER NOT NULL, signal_id INTEGER NOT NULL, res INTEGER NOT NULL, value REAL NOT NULL,
  PRIMARY KEY (ts, signal_id, res)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS event_ts ON event (ts);
`;

/**
 * 0.6.9: a kept kind of row (the day evaluation: one a day) over a year read
 * every row of the table through `context_ts`: 0.1 s after every plan run with
 * the page open, for a database of a year. Key first: a read without a key
 * keeps using the time index. Apart from the schema: an older database gets
 * it at its first start (under a second for a year on the laptop), and one
 * that has no room for it opens and works as before, only slower.
 */
const CONTEXT_KEY_INDEX =
  'CREATE INDEX IF NOT EXISTS context_key ON context (key, source, ts)';

export const TABLES = [
  'signal',
  'minute',
  'raw',
  'quarter',
  'hour',
  'day',
  'context',
  'event',
  'insights',
] as const;

type Row = Record<string, unknown>;

/**
 * 0.7.2: every table and index of a database, as SQLite keeps them: the text it
 * was made with. For a file from elsewhere (`lib/backup/file.ts`).
 */
export function shapeOf(db: SqliteDatabase): string[] {
  const rows = db
    .prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema')
    .all() as Row[];
  return rows
    .map(r =>
      [r.type, r.name, r.tbl_name, r.sql]
        .map(x => str(x).replace(/\s+/g, ' ').trim())
        .join('|')
    )
    .sort();
}

function num(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : Number(value);
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = num(value);
  return Number.isFinite(n) ? n : null;
}

function str(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function toAggregate(row: Row): Aggregate {
  return {
    signalId: num(row.signal_id),
    ts: num(row.ts),
    n: num(row.n),
    mean: numOrNull(row.mean),
    min: numOrNull(row.min),
    max: numOrNull(row.max),
    first: numOrNull(row.first),
    last: numOrNull(row.last),
    delta: numOrNull(row.delta),
    rise: numOrNull(row.rise),
  };
}

/**
 * 0.5.6: the columns of an aggregate, in the order `aggregateOf`
 * reads them. A row as an array takes a third of the memory of a row as an
 * object (measured 19-12, Node 26: 188 against 595 bytes per quarter row),
 * and a plan run that learns reads tens of thousands of them.
 */
const AGGREGATE_SELECT =
  'ts, signal_id, n, mean, min, max, first, last, delta, rise';

/** The same aggregate as `toAggregate`, from a row read as an array. */
function aggregateOf(row: readonly unknown[]): Aggregate {
  return {
    signalId: num(row[1]),
    ts: num(row[0]),
    n: num(row[2]),
    mean: numOrNull(row[3]),
    min: numOrNull(row[4]),
    max: numOrNull(row[5]),
    first: numOrNull(row[6]),
    last: numOrNull(row[7]),
    delta: numOrNull(row[8]),
    rise: numOrNull(row[9]),
  };
}

function toSignal(row: Row): SignalRow {
  return {
    id: num(row.id),
    key: str(row.key),
    deviceId: str(row.device_id),
    capability: str(row.capability),
    deviceName: str(row.device_name),
    title: str(row.title),
    units:
      row.units === null || row.units === undefined ? null : str(row.units),
    kind: str(row.kind) as SignalKind,
    firstSeen: num(row.first_seen),
    lastSeen: num(row.last_seen),
  };
}

function toInsights(row: Row): InsightsRow {
  return {
    ts: num(row.ts),
    signalId: num(row.signal_id),
    res: num(row.res),
    value: num(row.value),
  };
}

function toContext(row: Row): ContextRow {
  return {
    ts: num(row.ts),
    source: str(row.source),
    key: str(row.key),
    value:
      row.value === null || row.value === undefined ? null : str(row.value),
  };
}

/** `?, ?, ?` for a list of `n` values. */
function marks(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}

/** Per guard the journal, and how long a write waits for the disk. */
const JOURNALS = { wal: 'WAL', disk: 'DELETE', memory: 'MEMORY' } as const;
const WAITS = { wal: 'NORMAL', disk: 'FULL', memory: 'OFF' } as const;

/** Most statements with a list (`IN (?, …)`) that are kept ready. */
export const MAX_LIST_STATEMENTS = 64;

function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

export class SqliteStorage implements Storage {
  readonly layer = 1 as const;
  readonly kind = 'sqlite' as const;
  readonly location: string;

  private readonly db: SqliteDatabase;
  private readonly file: string | null;
  private readonly signalCache = new Map<string, SignalRow>();
  private readonly statements = new Map<string, SqliteStatement>();
  private readonly listStatements = new Map<string, SqliteStatement>();
  /** The statements that give their rows as arrays (see `lean`). */
  private readonly arrayRows = new WeakSet<SqliteStatement>();
  // Journal mode as SQLite reports it after asking for WAL.
  readonly journalMode: string;

  /** `file` null opens an in-memory database (tests). */
  constructor(
    sqlite: SqliteModule,
    file: string | null,
    guard: SqliteGuard = 'wal'
  ) {
    this.file = file;
    this.location = file === null ? ':memory:' : path.basename(file);
    this.db = new sqlite.DatabaseSync(file ?? ':memory:');
    try {
      // WAL keeps a write from blocking a read (export while recording).
      // A filesystem without shared memory refuses it; then the default
      // rollback journal stays, which is fine too.
      let mode = 'unknown';
      try {
        const row = this.db
          .prepare(`PRAGMA journal_mode=${JOURNALS[guard]}`)
          .get() as Row;
        mode = str(row?.journal_mode);
      } catch {
        mode = 'default';
      }
      this.journalMode = mode;
      this.db.exec(`PRAGMA synchronous=${WAITS[guard]}`);
      this.db.exec(SCHEMA);
      try {
        this.db.exec(CONTEXT_KEY_INDEX);
      } catch {
        // No room or not allowed: the same rows, read the slow way.
      }
      const version = this.getMeta('schema_version');
      if (version === null) {
        this.setMeta('schema_version', String(SQLITE_SCHEMA_VERSION));
      } else if (Number(version) > SQLITE_SCHEMA_VERSION) {
        throw new Error(
          `database schema ${version} is newer than this app (${SQLITE_SCHEMA_VERSION})`
        );
      }
      for (const row of this.db
        .prepare('SELECT * FROM signal')
        .all() as Row[]) {
        const signal = toSignal(row);
        this.signalCache.set(signal.key, signal);
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /**
   * 0.7.2: the connection itself, for the back-up alone (`lib/backup`): it
   * copies, counts and puts together whole tables. Signals added through it are
   * not in `listSignals()`.
   */
  connection(): SqliteDatabase {
    return this.db;
  }

  private stmt(sql: string, arrays = false): SqliteStatement {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      if (arrays) this.lean(statement);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /**
   * 0.5.6: asks a new statement for rows as arrays, where the
   * runtime can (Node 22.16); else its rows stay objects. `collect` reads
   * either.
   */
  private lean(statement: SqliteStatement): void {
    if (typeof statement.setReturnArrays !== 'function') return;
    try {
      statement.setReturnArrays(true);
      this.arrayRows.add(statement);
    } catch {
      // rows as objects, as before
    }
  }

  /**
   * 0.5.6: a read with a list of signals or sources, kept ready like
   * the other statements. It was prepared anew on every read (90 times in
   * the first plan run), and such a statement holds memory outside the
   * JavaScript heap until a full collection. The text differs only in the
   * number of values in the list; when there are ever more of them than
   * MAX_LIST_STATEMENTS, the oldest goes.
   */
  private listStmt(sql: string, arrays = false): SqliteStatement {
    let statement = this.listStatements.get(sql);
    if (statement) {
      // Used again = youngest again, so a busy one is not the one that goes.
      this.listStatements.delete(sql);
      this.listStatements.set(sql, statement);
      return statement;
    }
    statement = this.db.prepare(sql);
    if (arrays) this.lean(statement);
    if (this.listStatements.size >= MAX_LIST_STATEMENTS) {
      const oldest = this.listStatements.keys().next().value;
      if (oldest !== undefined) this.listStatements.delete(oldest);
    }
    this.listStatements.set(sql, statement);
    return statement;
  }

  /**
   * 0.5.6: the rows of a read, each turned into its own shape as it
   * comes. `all()` first builds every row as SQLite gives it and only then
   * the app's rows: a read of 12 000 quarters held both lists at once, and
   * what is alive at once is what makes the memory peak (rows that live
   * through a collection are moved to the long-lived part of the heap).
   * Without `iterate` (Node before 22.13) it reads as before.
   */
  private collect<T>(
    statement: SqliteStatement,
    params: readonly unknown[],
    shape: (row: Row) => T,
    /** For a statement asked with `arrays`: the same shape from an array. */
    shapeArray?: (row: readonly unknown[]) => T
  ): T[] {
    const out: T[] = [];
    const rows =
      typeof statement.iterate === 'function'
        ? statement.iterate(...params)
        : statement.all(...params);
    // Per row, not per statement: a runtime that takes the array mode but
    // still yields objects from iterate() must not read fields by index.
    for (const row of rows) {
      out.push(
        shapeArray && Array.isArray(row)
          ? shapeArray(row as unknown[])
          : shape(row as Row)
      );
    }
    return out;
  }

  private transaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The original error matters more.
      }
      throw error;
    }
  }

  ensureSignal(def: SignalDef, nowS: number): number {
    const known = this.signalCache.get(def.key);
    if (known) {
      const changed =
        known.deviceName !== def.deviceName ||
        known.title !== def.title ||
        known.units !== def.units ||
        known.kind !== def.kind;
      // last_seen is kept per hour, not per minute: it only tells when a
      // signal was last recorded, and writing it every minute would double
      // the writes for nothing.
      if (changed || nowS - known.lastSeen >= 3600) {
        this.stmt(
          'UPDATE signal SET device_name = ?, title = ?, units = ?, kind = ?, last_seen = ? WHERE id = ?'
        ).run(def.deviceName, def.title, def.units, def.kind, nowS, known.id);
        this.signalCache.set(def.key, {
          ...known,
          deviceName: def.deviceName,
          title: def.title,
          units: def.units,
          kind: def.kind,
          lastSeen: nowS,
        });
      }
      return known.id;
    }
    // 0.6.4: never the id of a signal that was merged away.
    const id = nextSignalId(
      [...this.signalCache.values()].map(s => s.id),
      this.getMeta(SIGNAL_TOP_META)
    );
    this.stmt(
      'INSERT INTO signal (id, key, device_id, capability, device_name, title, units, kind, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      def.key,
      def.deviceId,
      def.capability,
      def.deviceName,
      def.title,
      def.units,
      def.kind,
      nowS,
      nowS
    );
    const row = this.stmt('SELECT * FROM signal WHERE key = ?').get(
      def.key
    ) as Row;
    const signal = toSignal(row);
    this.signalCache.set(signal.key, signal);
    return signal.id;
  }

  listSignals(): SignalRow[] {
    return [...this.signalCache.values()].sort((a, b) => a.id - b.id);
  }

  private count(table: string, signalId: number): number {
    const row = this.db
      .prepare(`SELECT count(*) AS n FROM ${table} WHERE signal_id = ?`)
      .get(signalId) as Row;
    return num(row.n);
  }

  cutSignal(
    key: string,
    fromS: number,
    toS?: number,
    tables?: ReadonlyArray<keyof CutCounts>
  ): CutCounts | null {
    const signal = this.signalCache.get(key);
    if (!signal) return null;
    let counts: CutCounts | null = null;
    this.transaction(() => {
      counts = this.cut(
        signal.id,
        [fromS, toS ?? Number.MAX_SAFE_INTEGER],
        tables
      );
    });
    return counts;
  }

  /** The rows of one signal in a span, gone. Inside a transaction. */
  private cut(
    id: number,
    [fromS, toS]: Span,
    tables?: ReadonlyArray<keyof CutCounts>
  ): CutCounts {
    const drop = (table: keyof CutCounts): number =>
      tables !== undefined && !tables.includes(table)
        ? 0
        : num(
            this.stmt(
              `DELETE FROM ${table} WHERE signal_id = ? AND ts >= ? AND ts < ?`
            ).run(id, fromS, toS).changes
          );
    return {
      raw: drop('raw'),
      quarter: drop('quarter'),
      hour: drop('hour'),
      day: drop('day'),
      insights: drop('insights'),
    };
  }

  mergeSignal(
    fromKey: string,
    to: MergeTarget,
    cuts: readonly Span[] = [],
    metas: Readonly<Record<string, string>> = {}
  ): MergeCounts | null {
    const from = this.signalCache.get(fromKey);
    if (!from || fromKey === to.key) return null;
    const target = this.signalCache.get(to.key) ?? null;
    // 0.6.4: a device that was replaced: the signal recorded first keeps its
    // id, and only the rows of the other one are written again.
    const replaced = cuts.length > 0;
    const keep =
      target === null || (replaced && keepsOldId(from, target)) ? from : target;
    const goes = target === null ? null : keep === from ? target : from;
    const counts: MergeCounts = {
      mode: target ? 'merged' : 'renamed',
      raw: replaced ? null : 0,
      quarter: replaced ? null : 0,
      hour: replaced ? null : 0,
      day: replaced ? null : 0,
      context: 0,
      insights: replaced ? null : 0,
      overlaps: 0,
    };
    const levels: AggregateLevel[] = ['quarter', 'hour', 'day'];
    const firstSeen = Math.min(
      from.firstSeen,
      target?.firstSeen ?? from.firstSeen
    );
    const lastSeen = Math.max(from.lastSeen, target?.lastSeen ?? from.lastSeen);
    // What the page shows and how it is recorded: as the new device has it.
    const { title, units, kind } = target ?? from;

    this.transaction(() => {
      for (const span of cuts) this.cut(from.id, span);
      // Insights blocks: where both have the same block, the target keeps
      // its own (both are Homey's average for that block anyway). 0.6.4: a
      // device that was replaced keeps its own: the new one was somewhere
      // else then.
      if (target !== null && goes !== null) {
        const [gone, stays] = replaced
          ? [target.id, from.id]
          : [from.id, target.id];
        counts.overlaps += num(
          this.db
            .prepare(
              'DELETE FROM insights WHERE signal_id = ? AND (ts, res) IN (SELECT ts, res FROM insights WHERE signal_id = ?)'
            )
            .run(gone, stays).changes
        );
        const moved = num(
          this.db
            .prepare('UPDATE insights SET signal_id = ? WHERE signal_id = ?')
            .run(keep.id, goes.id).changes
        );
        if (!replaced) counts.insights = moved;
      } else if (!replaced) {
        counts.insights = this.count('insights', from.id);
      }

      // Text values (modes, states) are keyed by device and capability.
      // Found by time only, so this reads them all: of a replaced device the
      // caller moves them in one go.
      if (!replaced) {
        counts.context = num(
          this.db
            .prepare(
              'UPDATE context SET source = ?, key = ? WHERE source = ? AND key = ?'
            )
            .run(
              `device:${to.deviceId}`,
              to.capability,
              `device:${from.deviceId}`,
              from.capability
            ).changes
        );
      }

      if (goes === null) {
        // Nothing to merge with: the rows keep their signal id, only the
        // signal itself gets its new key and device.
        if (!replaced) {
          counts.raw = this.count('raw', from.id);
          for (const level of levels) {
            counts[level] = this.count(level, from.id);
          }
        }
      } else {
        this.moveRows(from, target!, keep, goes, counts);
        this.db.prepare('DELETE FROM signal WHERE id = ?').run(goes.id);
        // 0.6.4: its id is never given to another signal.
        if (goes.id > Number(this.getMeta(SIGNAL_TOP_META) ?? 0)) {
          this.setMeta(SIGNAL_TOP_META, String(goes.id));
        }
      }
      this.db
        .prepare(
          'UPDATE signal SET key = ?, device_id = ?, capability = ?, device_name = ?, title = ?, units = ?, kind = ?, first_seen = ?, last_seen = ? WHERE id = ?'
        )
        .run(
          to.key,
          to.deviceId,
          to.capability,
          target?.deviceName ?? to.deviceName,
          title,
          units,
          kind,
          firstSeen,
          lastSeen,
          keep.id
        );
      for (const [key, value] of Object.entries(metas)) {
        this.setMeta(key, value);
      }
    });

    this.signalCache.delete(fromKey);
    this.signalCache.set(to.key, {
      id: keep.id,
      key: to.key,
      deviceId: to.deviceId,
      capability: to.capability,
      deviceName: target?.deviceName ?? to.deviceName,
      title,
      units,
      kind,
      firstSeen,
      lastSeen,
    });
    return counts;
  }

  /**
   * The rows of `goes` to `keep`. Of a replaced device only what is there since
   * `goes` was first seen is looked at: no index leads to the rows of one
   * signal, but there is one by time. Inside a transaction.
   */
  private moveRows(
    from: SignalRow,
    target: SignalRow,
    keep: SignalRow,
    goes: SignalRow,
    counts: MergeCounts
  ): void {
    const since = (table: 'raw' | AggregateLevel): number =>
      counts.raw === null ? firstRowS(goes, table) : 0;
    const rawS = since('raw');
    // Raw: where both have the same minute, a known value wins; of two known
    // ones the target's.
    counts.overlaps += num(
      (
        this.db
          .prepare(
            'SELECT count(*) AS n FROM raw o JOIN raw t ON t.ts = o.ts WHERE o.signal_id = ? AND t.signal_id = ? AND o.ts >= ?'
          )
          .get(goes.id, keep.id, rawS) as Row
      ).n
    );
    this.db
      .prepare(
        'UPDATE raw SET value = (SELECT o.value FROM raw o WHERE o.signal_id = ? AND o.ts = raw.ts) ' +
          'WHERE signal_id = ? AND ts >= ? AND value IS NULL AND EXISTS ' +
          '(SELECT 1 FROM raw o WHERE o.signal_id = ? AND o.ts = raw.ts AND o.value IS NOT NULL)'
      )
      .run(from.id, target.id, rawS, from.id);
    this.db
      .prepare(
        'DELETE FROM raw WHERE signal_id = ? AND ts >= ? AND ts IN (SELECT ts FROM raw WHERE signal_id = ? AND ts >= ?)'
      )
      .run(from.id, rawS, target.id, rawS);
    const raw = num(
      this.db
        .prepare('UPDATE raw SET signal_id = ? WHERE signal_id = ? AND ts >= ?')
        .run(keep.id, goes.id, rawS).changes
    );
    if (counts.raw !== null) counts.raw = raw;

    // Summaries: a period both have is combined into one row.
    const fromIsOlder = from.firstSeen <= target.firstSeen;
    for (const level of ['quarter', 'hour', 'day'] as const) {
      const sinceS = since(level);
      const clashes = (
        this.db
          .prepare(
            `SELECT * FROM ${level} WHERE signal_id = ? AND ts >= ? AND ts IN (SELECT ts FROM ${level} WHERE signal_id = ? AND ts >= ?)`
          )
          .all(from.id, sinceS, target.id, sinceS) as Row[]
      ).map(toAggregate);
      const readTarget = this.db.prepare(
        `SELECT * FROM ${level} WHERE signal_id = ? AND ts = ?`
      );
      const combined: Aggregate[] = [];
      for (const old of clashes) {
        const kept = toAggregate(readTarget.get(target.id, old.ts) as Row);
        combined.push(
          fromIsOlder
            ? combineAggregates(old, kept, keep.id)
            : combineAggregates(kept, old, keep.id)
        );
      }
      const upsert = this.db.prepare(
        `INSERT OR REPLACE INTO ${level} (ts, signal_id, n, mean, min, max, first, last, delta, rise) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const a of combined) {
        upsert.run(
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
      counts.overlaps += clashes.length;
      this.db
        .prepare(
          `DELETE FROM ${level} WHERE signal_id = ? AND ts >= ? AND ts IN (SELECT ts FROM ${level} WHERE signal_id = ? AND ts >= ?)`
        )
        .run(goes.id, sinceS, keep.id, sinceS);
      const moved = num(
        this.db
          .prepare(
            `UPDATE ${level} SET signal_id = ? WHERE signal_id = ? AND ts >= ?`
          )
          .run(keep.id, goes.id, sinceS).changes
      );
      if (counts[level] !== null) counts[level] = moved;
    }
  }

  moveContext(
    fromDeviceId: string,
    toDeviceId: string,
    renames: ReadonlyArray<readonly [string, string]>
  ): number {
    const fromSource = `device:${fromDeviceId}`;
    const toSource = `device:${toDeviceId}`;
    let changed = 0;
    this.transaction(() => {
      const rename = this.db.prepare(
        'UPDATE context SET source = ?, key = ? WHERE source = ? AND key = ?'
      );
      for (const [oldKey, newKey] of renames) {
        changed += num(
          rename.run(toSource, newKey, fromSource, oldKey).changes
        );
      }
      if (fromSource !== toSource) {
        changed += num(
          this.db
            .prepare('UPDATE context SET source = ? WHERE source = ?')
            .run(toSource, fromSource).changes
        );
      }
    });
    return changed;
  }

  writeMinute(minute: MinuteRow, rows: RawRow[]): void {
    const insertMinute = this.stmt(
      'INSERT OR REPLACE INTO minute (ts, ok, failed) VALUES (?, ?, ?)'
    );
    const insertRaw = this.stmt(
      'INSERT OR REPLACE INTO raw (ts, signal_id, value) VALUES (?, ?, ?)'
    );
    this.transaction(() => {
      insertMinute.run(minute.ts, minute.ok, minute.failed);
      for (const row of rows) insertRaw.run(row.ts, row.signalId, row.value);
    });
  }

  readMinutes(fromS: number, toS: number): MinuteRow[] {
    return this.collect(
      this.stmt(
        'SELECT ts, ok, failed FROM minute WHERE ts >= ? AND ts < ? ORDER BY ts'
      ),
      [fromS, toS],
      row => ({
        ts: num(row.ts),
        ok: num(row.ok),
        failed: num(row.failed),
      })
    );
  }

  firstMinuteFrom(fromS: number): number | null {
    const row = this.stmt('SELECT min(ts) AS ts FROM minute WHERE ts >= ?').get(
      fromS
    ) as Row | undefined;
    return numOrNull(row?.ts);
  }

  readRaw(fromS: number, toS: number, limit = -1): RawRow[] {
    return this.collect(
      this.stmt(
        'SELECT ts, signal_id, value FROM raw WHERE ts >= ? AND ts < ? ORDER BY ts, signal_id LIMIT ?'
      ),
      [fromS, toS, limit],
      row => ({
        ts: num(row.ts),
        signalId: num(row.signal_id),
        value: numOrNull(row.value),
      })
    );
  }

  writeAggregates(level: AggregateLevel, rows: Aggregate[]): void {
    const insert = this.stmt(
      `INSERT OR REPLACE INTO ${level} (ts, signal_id, n, mean, min, max, first, last, delta, rise) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.transaction(() => {
      for (const a of rows) {
        insert.run(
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
    });
  }

  readAggregates(
    level: AggregateLevel,
    fromS: number,
    toS: number,
    limit = -1
  ): Aggregate[] {
    return this.collect(
      this.stmt(
        `SELECT ${AGGREGATE_SELECT} FROM ${level} WHERE ts >= ? AND ts < ? ORDER BY ts, signal_id LIMIT ?`,
        true
      ),
      [fromS, toS, limit],
      toAggregate,
      aggregateOf
    );
  }

  writeInsights(rows: InsightsRow[]): void {
    if (rows.length === 0) return;
    const insert = this.stmt(
      'INSERT OR REPLACE INTO insights (ts, signal_id, res, value) VALUES (?, ?, ?, ?)'
    );
    this.transaction(() => {
      for (const r of rows) insert.run(r.ts, r.signalId, r.res, r.value);
    });
  }

  readInsights(fromS: number, toS: number, limit = -1): InsightsRow[] {
    return this.collect(
      this.stmt(
        'SELECT ts, signal_id, res, value FROM insights WHERE ts >= ? AND ts < ? ORDER BY ts, signal_id, res LIMIT ?'
      ),
      [fromS, toS, limit],
      toInsights
    );
  }

  readInsightsFor(
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): InsightsRow[] {
    const ids = signalIds.filter(id => Number.isInteger(id));
    if (ids.length === 0) return [];
    return this.collect(
      this.listStmt(
        `SELECT ts, signal_id, res, value FROM insights WHERE ts >= ? AND ts < ? AND signal_id IN (${marks(ids.length)}) ORDER BY ts, signal_id, res`
      ),
      [fromS, toS, ...ids],
      toInsights
    );
  }

  readAggregatesFor(
    level: AggregateLevel,
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): Aggregate[] {
    const ids = signalIds.filter(id => Number.isInteger(id));
    if (ids.length === 0) return [];
    return this.collect(
      this.listStmt(
        `SELECT ${AGGREGATE_SELECT} FROM ${level} WHERE ts >= ? AND ts < ? AND signal_id IN (${marks(ids.length)}) ORDER BY ts, signal_id`,
        true
      ),
      [fromS, toS, ...ids],
      toAggregate,
      aggregateOf
    );
  }

  insightsSignalIds(): number[] {
    return (
      this.db.prepare('SELECT DISTINCT signal_id FROM insights').all() as Row[]
    ).map(row => num(row.signal_id));
  }

  writeContext(rows: ContextRow[]): void {
    if (rows.length === 0) return;
    const insert = this.stmt(
      'INSERT INTO context (ts, source, key, value) VALUES (?, ?, ?, ?)'
    );
    this.transaction(() => {
      for (const row of rows)
        insert.run(row.ts, row.source, row.key, row.value);
    });
  }

  readContext(fromS: number, toS: number): ContextRow[] {
    return this.collect(
      this.stmt(
        'SELECT ts, source, key, value FROM context WHERE ts >= ? AND ts < ? ORDER BY ts, rowid'
      ),
      [fromS, toS],
      toContext
    );
  }

  readContextFor(
    sources: readonly string[],
    fromS: number,
    toS: number,
    key?: string
  ): ContextRow[] {
    if (sources.length === 0) return [];
    const params: Array<string | number> = [fromS, toS, ...sources];
    if (key !== undefined) params.push(key);
    return this.collect(
      this.listStmt(
        `SELECT ts, source, key, value FROM context WHERE ts >= ? AND ts < ? AND source IN (${marks(sources.length)})${key === undefined ? '' : ' AND key = ?'} ORDER BY ts, rowid`
      ),
      params,
      toContext
    );
  }

  trimContext(source: string, key: string, keep: number): number {
    const limit = Math.max(0, Math.floor(keep));
    const total = num(
      (
        this.stmt(
          'SELECT count(*) AS n FROM context WHERE source = ? AND key = ?'
        ).get(source, key) as Row
      ).n
    );
    if (total <= limit) return total;
    this.stmt(
      'DELETE FROM context WHERE rowid IN (SELECT rowid FROM context WHERE source = ? AND key = ? ORDER BY ts, rowid LIMIT ?)'
    ).run(source, key, total - limit);
    return limit;
  }

  writeEvent(event: EventRow): void {
    this.stmt(
      'INSERT INTO event (ts, kind, text, data) VALUES (?, ?, ?, ?)'
    ).run(event.ts, event.kind, event.text, event.data ?? null);
  }

  readEvents(fromS: number, toS: number): EventRow[] {
    return (
      this.stmt(
        'SELECT ts, kind, text, data FROM event WHERE ts >= ? AND ts < ? ORDER BY ts, rowid'
      ).all(fromS, toS) as Row[]
    ).map(row => ({
      ts: num(row.ts),
      kind: str(row.kind),
      text: str(row.text),
      data: row.data === null || row.data === undefined ? null : str(row.data),
    }));
  }

  getMeta(key: string): string | null {
    const row = this.stmt('SELECT value FROM meta WHERE key = ?').get(key) as
      Row | undefined;
    return row === undefined ? null : str(row.value);
  }

  setMeta(key: string, value: string): void {
    this.stmt('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      key,
      value
    );
  }

  pruneRaw(beforeS: number): { raw: number; minutes: number } {
    let raw = 0;
    let minutes = 0;
    this.transaction(() => {
      raw = num(this.stmt('DELETE FROM raw WHERE ts < ?').run(beforeS).changes);
      minutes = num(
        this.stmt('DELETE FROM minute WHERE ts < ?').run(beforeS).changes
      );
    });
    return { raw, minutes };
  }

  stats(): StorageStats {
    const tables: StorageStats['tables'] = {};
    for (const table of TABLES) {
      if (table === 'signal') {
        const row = this.stmt(
          'SELECT count(*) AS n, min(first_seen) AS oldest, max(last_seen) AS newest FROM signal'
        ).get() as Row;
        tables[table] = {
          rows: num(row.n),
          oldest: numOrNull(row.oldest),
          newest: numOrNull(row.newest),
        };
        continue;
      }
      // 0.6.9: three questions, not one: asked together SQLite reads every
      // value of every row, and the whole app waits for it (0.4 s for a year
      // of raw values on the laptop); apart, the ends come from the index.
      const row = this.stmt(
        `SELECT (SELECT count(*) FROM ${table}) AS n, (SELECT min(ts) FROM ${table}) AS oldest, (SELECT max(ts) FROM ${table}) AS newest`
      ).get() as Row;
      tables[table] = {
        rows: num(row.n),
        oldest: numOrNull(row.oldest),
        newest: numOrNull(row.newest),
      };
    }
    const walBytes =
      this.file === null
        ? 0
        : fileSize(`${this.file}-wal`) + fileSize(`${this.file}-shm`);
    const bytes = this.file === null ? 0 : fileSize(this.file) + walBytes;
    return { bytes, walBytes, tables };
  }

  close(): void {
    this.statements.clear();
    this.listStatements.clear();
    this.db.close();
  }
}
