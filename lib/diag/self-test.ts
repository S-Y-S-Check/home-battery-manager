import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import v8 from 'node:v8';
import { APP_NAME } from '../app-name';
import { describeError } from '../logger';

/**
 * Start-up self test: what this Homey offers the app, measured rather than
 * assumed. Answers open points about Homey Self-hosted Server (Node version,
 * memory, a writable /userdata, node:sqlite) before the database is built
 * on top of them.
 *
 * Never throws and never hangs: every step is caught on its own, the slow
 * ones have a time limit, and a failing step is reported in `errors` while
 * the other steps still run. The app runtime on a Homey is not a plain Node
 * process, so nothing here may assume that a Node API works as on a laptop.
 */

// Written once and left in place, so a later start can tell whether
// /userdata survived a restart or an app update. Holds only a timestamp:
// /userdata may be reachable over HTTP at /app/<id>/userdata/, so nothing in
// it may be secret.
export const USERDATA_MARKER = 'selftest-marker.txt';

export const STEP_TIMEOUT_MS = 10_000;

export interface SqliteModuleLike {
  DatabaseSync: new (location: string) => {
    prepare(sql: string): { get(): unknown };
    close(): void;
  };
}

export interface SqliteLoad {
  module: SqliteModuleLike;
  loader: string;
}

export interface HeapStatisticsLike {
  used_heap_size: number;
  total_heap_size: number;
  external_memory?: number;
}

/**
 * Memory as far as this runtime lets it be read. On Homey Self-hosted
 * Server process.memoryUsage() fails with ENOENT (measured 29-11-2026): it
 * reads the resident size from /proc, which the app cannot see. The V8 heap
 * figures and the peak resident size (getrusage) need no /proc, so they are
 * the fallback.
 */
export interface MemoryReading {
  source: 'memoryUsage' | 'v8';
  rssMb: number | null;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number | null;
  // Peak resident size since the app started.
  maxRssMb: number | null;
}

export interface SelfTestDeps {
  userdataDir: string;
  now: () => number;
  appVersion: string | null;
  homeyVersion: string | null;
  platform: string | null;
  platformVersion: number | null;
  nodeVersion?: () => string;
  memoryUsage?: () => NodeJS.MemoryUsage;
  heapStatistics?: () => HeapStatisticsLike;
  resourceUsage?: () => { maxRSS: number };
  loadSqlite?: () => SqliteLoad;
  // File operations of the /userdata step; tests pass one that never
  // answers, to exercise the time limit without racing a real disk.
  fs?: UserdataFs;
  stepTimeoutMs?: number;
}

export interface SelfTestResult {
  at: string;
  appVersion: string | null;
  homey: {
    version: string | null;
    platform: string | null;
    platformVersion: number | null;
  };
  node: { version: string | null; major: number | null };
  memory: MemoryReading | null;
  userdata: {
    ok: boolean;
    ms: number | null;
    // When the marker file was first written; earlier than this start means
    // /userdata kept its contents across a restart or update.
    markerSince: string | null;
    markerIsNew: boolean | null;
    error: string | null;
  };
  sqlite: {
    available: boolean;
    ok: boolean;
    version: string | null;
    loader: string | null;
    error: string | null;
  };
  webAssembly: boolean;
  // One line per step that failed outside its own section, "step: error".
  errors: string[];
}

function mb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

function nodeMajor(version: string | null): number | null {
  if (version === null) return null;
  const match = /^v?(\d+)\./.exec(version);
  return match ? Number(match[1]) : null;
}

/**
 * Loads node:sqlite synchronously, not with import(): a dynamic import
 * depends on how the host loaded this module, a builtin lookup does not.
 * getBuiltinModule (Node 22.3+) first, require as the fallback.
 */
export function defaultLoadSqlite(): SqliteLoad {
  const lookup = (process as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof lookup === 'function') {
    const mod = lookup.call(process, 'node:sqlite');
    if (mod) {
      return { module: mod as SqliteModuleLike, loader: 'getBuiltinModule' };
    }
  }
  // Builtins resolve the same from any base path.
  const req = createRequire(path.join(process.cwd(), 'selftest.js'));
  return { module: req('node:sqlite') as SqliteModuleLike, loader: 'require' };
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label}: no answer after ${ms} ms`)),
      ms
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export interface UserdataFs {
  writeFile(file: string, data: string, encoding: 'utf8'): Promise<void>;
  readFile(file: string, encoding: 'utf8'): Promise<string>;
  unlink(file: string): Promise<void>;
}

async function testUserdata(
  dir: string,
  now: () => number,
  fsOps: UserdataFs = fsp
): Promise<SelfTestResult['userdata']> {
  const result: SelfTestResult['userdata'] = {
    ok: false,
    ms: null,
    markerSince: null,
    markerIsNew: null,
    error: null,
  };
  const started = now();
  const probe = path.join(dir, `.selftest-${randomUUID()}.tmp`);
  try {
    const content = `selftest ${new Date(started).toISOString()}`;
    await fsOps.writeFile(probe, content, 'utf8');
    const back = await fsOps.readFile(probe, 'utf8');
    await fsOps.unlink(probe);
    if (back !== content) throw new Error('read back differs from write');
    result.ok = true;
    result.ms = now() - started;
  } catch (error) {
    result.error = describeError(error);
    await fsOps.unlink(probe).catch(() => undefined);
    return result;
  }

  const marker = path.join(dir, USERDATA_MARKER);
  try {
    result.markerSince = (await fsOps.readFile(marker, 'utf8')).trim();
    result.markerIsNew = false;
  } catch {
    try {
      const since = new Date(started).toISOString();
      await fsOps.writeFile(marker, since, 'utf8');
      result.markerSince = since;
      result.markerIsNew = true;
    } catch (error) {
      result.error = `marker: ${describeError(error)}`;
    }
  }
  return result;
}

function testSqlite(load: () => SqliteLoad): SelfTestResult['sqlite'] {
  let loaded: SqliteLoad;
  try {
    loaded = load();
  } catch (error) {
    return {
      available: false,
      ok: false,
      version: null,
      loader: null,
      error: describeError(error),
    };
  }
  try {
    const db = new loaded.module.DatabaseSync(':memory:');
    try {
      const row = db.prepare('select sqlite_version() as v').get() as
        { v?: unknown } | undefined;
      return {
        available: true,
        ok: true,
        version: row?.v === undefined ? null : String(row.v),
        loader: loaded.loader,
        error: null,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return {
      available: true,
      ok: false,
      version: null,
      loader: loaded.loader,
      error: describeError(error),
    };
  }
}

type MemoryDeps = Pick<
  SelfTestDeps,
  'memoryUsage' | 'heapStatistics' | 'resourceUsage'
>;

function readMemory(deps: MemoryDeps, errors: string[]): MemoryReading | null {
  let maxRssMb: number | null = null;
  try {
    // maxRSS is in kilobytes.
    const usage = (deps.resourceUsage ?? (() => process.resourceUsage()))();
    maxRssMb = mb(usage.maxRSS * 1024);
  } catch (error) {
    errors.push(`resourceUsage: ${describeError(error)}`);
  }

  try {
    const usage = (deps.memoryUsage ?? (() => process.memoryUsage()))();
    return {
      source: 'memoryUsage',
      rssMb: mb(usage.rss),
      heapUsedMb: mb(usage.heapUsed),
      heapTotalMb: mb(usage.heapTotal),
      externalMb: mb(usage.external),
      maxRssMb,
    };
  } catch (error) {
    errors.push(`memoryUsage: ${describeError(error)}`);
  }

  try {
    const heap = (deps.heapStatistics ?? (() => v8.getHeapStatistics()))();
    return {
      source: 'v8',
      rssMb: null,
      heapUsedMb: mb(heap.used_heap_size),
      heapTotalMb: mb(heap.total_heap_size),
      externalMb:
        typeof heap.external_memory === 'number'
          ? mb(heap.external_memory)
          : null,
      maxRssMb,
    };
  } catch (error) {
    errors.push(`heapStatistics: ${describeError(error)}`);
    return null;
  }
}

// Set once process.memoryUsage() has failed (ENOENT on Homey Self-hosted
// Server): later readings go straight to the V8 figures.
let memoryUsageFails = false;

/**
 * Memory now, for the recorder (once a minute) and the Data page. Same
 * fallbacks as the self test, without the error list.
 */
export function memoryNow(deps: MemoryDeps = {}): MemoryReading | null {
  const errors: string[] = [];
  const reading = readMemory(
    memoryUsageFails
      ? {
          ...deps,
          memoryUsage: () => {
            throw new Error('skipped');
          },
        }
      : deps,
    errors
  );
  if (errors.some(e => e.startsWith('memoryUsage'))) memoryUsageFails = true;
  return reading;
}

export async function runSelfTest(deps: SelfTestDeps): Promise<SelfTestResult> {
  const errors: string[] = [];
  const timeoutMs = deps.stepTimeoutMs ?? STEP_TIMEOUT_MS;

  let nodeVersion: string | null = null;
  try {
    nodeVersion = (deps.nodeVersion ?? (() => process.version))() ?? null;
  } catch (error) {
    errors.push(`node: ${describeError(error)}`);
  }

  const memory = readMemory(deps, errors);

  let userdata: SelfTestResult['userdata'];
  try {
    userdata = await withTimeout(
      testUserdata(deps.userdataDir, deps.now, deps.fs),
      timeoutMs,
      '/userdata'
    );
  } catch (error) {
    userdata = {
      ok: false,
      ms: null,
      markerSince: null,
      markerIsNew: null,
      error: describeError(error),
    };
  }

  // Synchronous by nature; a builtin that blocks cannot be timed out here,
  // which is why it runs after the other steps.
  const sqlite = testSqlite(deps.loadSqlite ?? defaultLoadSqlite);

  return {
    at: new Date(deps.now()).toISOString(),
    appVersion: deps.appVersion,
    homey: {
      version: deps.homeyVersion,
      platform: deps.platform,
      platformVersion: deps.platformVersion,
    },
    node: { version: nodeVersion, major: nodeMajor(nodeVersion) },
    memory,
    userdata,
    sqlite,
    // Fallback layer 2 of the database (SQLite in WebAssembly) needs this.
    webAssembly:
      typeof (globalThis as { WebAssembly?: unknown }).WebAssembly === 'object',
    errors,
  };
}

function appName(nl: boolean): string {
  return nl ? APP_NAME.nl : APP_NAME.en;
}

/** The one timeline line, in Dutch or English. */
export function formatSelfTestLine(
  result: SelfTestResult,
  language: string
): string {
  const nl = language === 'nl';
  const failed = nl ? 'mislukt' : 'failed';
  const missing = nl ? 'ontbreekt' : 'missing';
  const unknown = nl ? 'onbekend' : 'unknown';
  const sqlite = result.sqlite.ok
    ? `SQLite ${result.sqlite.version ?? ''} ok`.replace('  ', ' ')
    : `SQLite ${result.sqlite.available ? failed : missing}`;
  const userdata = `/userdata ${result.userdata.ok ? 'ok' : failed}`;
  const started = nl ? 'gestart' : 'started';
  const memoryLabel = nl ? 'geheugen' : 'memory';
  const m = result.memory;
  const memory =
    m === null
      ? `${memoryLabel} ${unknown}`
      : m.rssMb !== null
        ? `${memoryLabel} ${Math.round(m.rssMb)} MB`
        : m.maxRssMb !== null
          ? `${memoryLabel} max ${Math.round(m.maxRssMb)} MB`
          : `heap ${Math.round(m.heapUsedMb)} MB`;
  return [
    `${appName(nl)} ${result.appVersion ?? ''} ${started}`.replace('  ', ' '),
    `Node ${result.node.version ?? unknown}`,
    memory,
    userdata,
    sqlite,
  ].join(' · ');
}

/** The timeline line when the self test itself, or storing it, failed. */
export function formatSelfTestFailureLine(
  appVersion: string | null,
  step: string,
  error: string,
  language: string
): string {
  const nl = language === 'nl';
  const text = nl ? 'zelftest mislukt bij' : 'self test failed at';
  // The timeline shows a short excerpt; keep the error to one short line.
  const short = error.length > 160 ? `${error.slice(0, 157)}...` : error;
  return `${appName(nl)} ${appVersion ?? ''} · ${text} ${step}: ${short}`.replace(
    '  ',
    ' '
  );
}
