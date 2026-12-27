import fs from 'node:fs';
import path from 'node:path';
import type { ContextRow } from '../db/types';
import { defaultLoadSqlite } from '../diag/self-test';

/**
 * 0.7.2 [S]: the folder with the databases of the app, as the change at the
 * start needs it (`change.ts`): a database is open only for a moment, and what
 * was written is on the disk before the next step begins. On its own, so that a
 * test can stop the app at every step and fill the disk.
 *
 * Homey can lose the power any moment. The order is always: written, on the
 * disk, and only then named; and the name itself is brought to the disk too.
 */

/** A database that is open for a moment. */
export interface OpenDb {
  get(key: string): string | null;
  /** Throws when it cannot be written, or reads back as something else. */
  set(key: string, value: string): void;
  readContextFor(
    sources: readonly string[],
    fromS: number,
    toS: number,
    key?: string
  ): ContextRow[];
  signals(): number;
}

export interface Disk {
  /** The names of the files. */
  list(): string[];
  /** Is it there, with something in it? */
  has(file: string): boolean;
  /** Bytes, with what SQLite keeps beside it; 0: not there. */
  size(file: string): number;
  /** `look`: nothing is written, not even by SQLite itself. */
  open<T>(file: string, use: (db: OpenDb) => T, look?: boolean): T;
  rename(from: string, to: string): void;
  /** What is in this file is on the disk. */
  flush(file: string): void;
  /** And so are the names of the files. */
  flushNames(): void;
  /** The file and what SQLite keeps beside it. */
  remove(file: string): void;
  /** Bytes free; null: not known. */
  free(): number | null;
}

const BESIDE = ['', '-wal', '-shm', '-journal'] as const;

interface Database {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...p: unknown[]): unknown;
    all(...p: unknown[]): unknown[];
    run(...p: unknown[]): unknown;
  };
  close(): void;
}
type Sqlite = {
  DatabaseSync: new (file: string, o?: { readOnly?: boolean }) => Database;
};

/** Null: this Homey has no SQLite, so there is nothing to change over. */
export function folderOf(dir: string): Disk | null {
  let sqlite: Sqlite;
  try {
    sqlite = defaultLoadSqlite().module as unknown as Sqlite;
  } catch {
    return null;
  }
  const at = (file: string): string => path.join(dir, file);
  const bytes = (file: string): number => {
    try {
      return fs.statSync(at(file)).size;
    } catch {
      return 0;
    }
  };
  return {
    list: () => fs.readdirSync(dir),
    has: file => bytes(file) > 0,
    size: file => BESIDE.reduce((n, x) => n + bytes(file + x), 0),
    open: (file, use, look = false) => {
      const db = new sqlite.DatabaseSync(at(file), { readOnly: look });
      try {
        db.exec('PRAGMA synchronous=FULL');
        const get = (key: string): string | null => {
          const row = db
            .prepare('SELECT value FROM meta WHERE key = ?')
            .get(key) as { value: string } | undefined;
          return row?.value ?? null;
        };
        return use({
          get,
          set: (key, value) => {
            db.prepare(
              'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'
            ).run(key, value);
            if (get(key) !== value) throw new Error(`${key} reads back wrong`);
          },
          readContextFor: (sources, fromS, toS, key) =>
            db
              .prepare(
                `SELECT ts, source, key, value FROM context WHERE ts >= ? AND ts < ? AND source IN (${sources.map(() => '?').join(', ')})${key === undefined ? '' : ' AND key = ?'} ORDER BY ts, rowid`
              )
              .all(
                fromS,
                toS,
                ...sources,
                ...(key === undefined ? [] : [key])
              ) as ContextRow[],
          signals: () =>
            Number(
              (
                db.prepare('SELECT count(*) AS n FROM signal').get() as {
                  n: number;
                }
              ).n
            ),
        });
      } finally {
        db.close();
      }
    },
    rename: (from, to) => fs.renameSync(at(from), at(to)),
    flush: file => {
      const fd = fs.openSync(at(file), 'r+');
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    },
    flushNames: () => {
      try {
        const fd = fs.openSync(dir, 'r');
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Not on every system (Windows, where the tests run); on Homey it is.
      }
    },
    remove: file => {
      for (const x of BESIDE) fs.rmSync(at(file + x), { force: true });
    },
    free: () => {
      try {
        const s = fs.statfsSync(dir);
        return s.bavail * s.bsize;
      } catch {
        return null;
      }
    },
  };
}

/** What went wrong with a database, for who has to choose what to do now. */
export type Trouble =
  /** No room to write. */
  | 'full'
  /** Held by another process for a moment: it says nothing of the file. */
  | 'held'
  /** This file is no database, or a damaged one. */
  | 'broken';

export function troubleOf(error: unknown, free: () => number | null): Trouble {
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  // SQLite puts more detail in the higher bits.
  const what = Number(errcode) & 0xff;
  const [BUSY, LOCKED, IOERR, FULL, CANTOPEN] = [5, 6, 10, 13, 14];
  if (code === 'ENOSPC' || what === FULL) return 'full';
  if (what === BUSY || what === LOCKED) return 'held';
  // Without room SQLite cannot make the files beside it either.
  if ((what === IOERR || what === CANTOPEN) && (free() ?? Infinity) < 5e6) {
    return 'full';
  }
  return 'broken';
}
