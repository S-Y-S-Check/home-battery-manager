import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import { describeError } from '../logger';
import { defaultLoadSqlite, type SqliteLoad } from '../diag/self-test';
import { FileStorage } from './file-storage';
import { SqliteStorage, type SqliteModule } from './sqlite-storage';
import type { Storage } from './types';

/**
 * Picks the storage layer at start: SQLite first, plain files when
 * SQLite cannot be loaded or opened, and reports which one and why.
 *
 * The database lives in /userdata, which Homey Self-hosted Server serves
 * over HTTP without a login (measured 29-11-2026) but without a directory
 * listing (measured 30-11-2026: the directory itself answers 404). The name
 * therefore carries 128 random bits and is kept in the app settings, which
 * only signed-in users can read.
 */

export const DATABASE_NAME_PATTERN = /^ems-[0-9a-f]{32}$/;

export function newDatabaseName(
  random: (bytes: number) => Buffer = randomBytes
): string {
  return `ems-${random(16).toString('hex')}`;
}

export function isDatabaseName(value: unknown): value is string {
  return typeof value === 'string' && DATABASE_NAME_PATTERN.test(value);
}

export interface LayerAttempt {
  layer: 1 | 3;
  ok: boolean;
  error: string | null;
}

export interface OpenedStorage {
  storage: Storage;
  attempts: LayerAttempt[];
  // SQLite journal mode (wal, delete, ...), null for the file layer.
  journalMode: string | null;
}

export interface OpenStorageOptions {
  dir: string;
  name: string;
  loadSqlite?: () => SqliteLoad;
  // Skip SQLite: tests, and a later setting to force the fallback.
  skipSqlite?: boolean;
  now?: () => number;
  /** Waits between tries; a plain timer by default. */
  wait?: (ms: number) => Promise<void>;
}

/** A database file with something in it is there; it is only looked at. */
export function hasSqliteFile(dir: string, name: string): boolean {
  try {
    return statSync(path.join(dir, `${name}.sqlite`)).size > 0;
  } catch {
    return false;
  }
}

function probe(storage: Storage, now: () => number): void {
  const stamp = new Date(now()).toISOString();
  storage.setMeta('last_open', stamp);
  if (storage.getMeta('last_open') !== stamp) {
    throw new Error('meta read back differs from write');
  }
}

/**
 * The waits (ms) between tries when SQLite is there but the file does not
 * open: 0.6.9. A database that is held for a moment (a backup, the app that
 * stops) cost the whole history until the next restart.
 */
const RETRY_WAITS_MS: readonly number[] = [500, 1000, 2000];

export async function openStorage(
  options: OpenStorageOptions
): Promise<OpenedStorage> {
  const now = options.now ?? Date.now;
  const attempts: LayerAttempt[] = [];
  const wait =
    options.wait ??
    ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));

  if (!options.skipSqlite) {
    let error: unknown = null;
    let sqlite: SqliteModule | null = null;
    try {
      const loaded = (options.loadSqlite ?? defaultLoadSqlite)();
      sqlite = loaded.module as unknown as SqliteModule;
    } catch (e) {
      // This Homey has no SQLite: waiting changes nothing.
      error = e;
    }
    for (let i = 0; sqlite !== null && i <= RETRY_WAITS_MS.length; i++) {
      if (i > 0) await wait(RETRY_WAITS_MS[i - 1]!);
      let storage: SqliteStorage | null = null;
      try {
        storage = new SqliteStorage(
          sqlite,
          path.join(options.dir, `${options.name}.sqlite`)
        );
        probe(storage, now);
        attempts.push({ layer: 1, ok: true, error: null });
        return { storage, attempts, journalMode: storage.journalMode };
      } catch (e) {
        error = e;
        try {
          storage?.close();
        } catch {
          // Already failing; the first error is the one to report.
        }
      }
    }
    attempts.push({ layer: 1, ok: false, error: describeError(error) });
  }

  try {
    const storage = new FileStorage(
      path.join(options.dir, `${options.name}-files`)
    );
    probe(storage, now);
    attempts.push({ layer: 3, ok: true, error: null });
    return { storage, attempts, journalMode: null };
  } catch (error) {
    attempts.push({ layer: 3, ok: false, error: describeError(error) });
  }

  throw new Error(
    `no storage layer works: ${attempts
      .map(a => `layer ${a.layer}: ${a.error}`)
      .join('; ')}`
  );
}
