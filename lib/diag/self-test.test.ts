import { APP_NAME } from '../app-name';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  defaultLoadSqlite,
  formatSelfTestFailureLine,
  formatSelfTestLine,
  runSelfTest,
  USERDATA_MARKER,
  type SelfTestDeps,
  type SqliteLoad,
} from './self-test';

let dir: string;

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'selftest-'));
});

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

const fakeSqlite: SqliteLoad = {
  loader: 'fake',
  module: {
    DatabaseSync: class {
      prepare() {
        return { get: () => ({ v: '3.50.1' }) };
      }
      close() {}
    },
  },
};

function deps(overrides: Partial<SelfTestDeps> = {}): SelfTestDeps {
  return {
    userdataDir: dir,
    now: () => Date.parse('2026-12-01T08:00:00Z'),
    appVersion: '0.1.0',
    homeyVersion: '13.5.4',
    platform: 'local',
    platformVersion: 2,
    nodeVersion: () => 'v22.17.1',
    memoryUsage: () => ({
      rss: 64 * 1024 * 1024,
      heapUsed: 20 * 1024 * 1024,
      heapTotal: 30 * 1024 * 1024,
      external: 2 * 1024 * 1024,
      arrayBuffers: 0,
    }),
    heapStatistics: () => ({
      used_heap_size: 18 * 1024 * 1024,
      total_heap_size: 28 * 1024 * 1024,
      external_memory: 1024 * 1024,
    }),
    resourceUsage: () => ({ maxRSS: 70 * 1024 }),
    loadSqlite: () => fakeSqlite,
    ...overrides,
  };
}

describe('runSelfTest', () => {
  it('reports Node, memory, Homey and a working /userdata', async () => {
    const result = await runSelfTest(deps());
    expect(result.node).toEqual({ version: 'v22.17.1', major: 22 });
    expect(result.memory).toEqual({
      source: 'memoryUsage',
      rssMb: 64,
      heapUsedMb: 20,
      heapTotalMb: 30,
      externalMb: 2,
      maxRssMb: 70,
    });
    expect(result.homey).toEqual({
      version: '13.5.4',
      platform: 'local',
      platformVersion: 2,
    });
    expect(result.userdata).toMatchObject({ ok: true, error: null });
    expect(result.sqlite).toEqual({
      available: true,
      ok: true,
      version: '3.50.1',
      loader: 'fake',
      error: null,
    });
    expect(result.webAssembly).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('leaves only the marker behind, and recognises it on the next start', async () => {
    const first = await runSelfTest(deps());
    expect(first.userdata.markerIsNew).toBe(true);
    expect(await fsp.readdir(dir)).toEqual([USERDATA_MARKER]);

    const second = await runSelfTest(
      deps({ now: () => Date.parse('2026-12-02T08:00:00Z') })
    );
    expect(second.userdata.markerIsNew).toBe(false);
    expect(second.userdata.markerSince).toBe('2026-12-01T08:00:00.000Z');
  });

  it('reports a /userdata that cannot be written', async () => {
    const result = await runSelfTest(
      deps({ userdataDir: path.join(dir, 'does-not-exist') })
    );
    expect(result.userdata.ok).toBe(false);
    expect(result.userdata.error).toMatch(/ENOENT/);
  });

  it('reports node:sqlite missing', async () => {
    const result = await runSelfTest(
      deps({
        loadSqlite: () => {
          throw new Error('No such built-in module: node:sqlite');
        },
      })
    );
    expect(result.sqlite).toEqual({
      available: false,
      ok: false,
      version: null,
      loader: null,
      error: 'No such built-in module: node:sqlite',
    });
  });

  it('reports node:sqlite present but failing', async () => {
    const result = await runSelfTest(
      deps({
        loadSqlite: () => ({
          loader: 'fake',
          module: {
            DatabaseSync: class {
              constructor() {
                throw new Error('disk I/O error');
              }
              prepare(): { get(): unknown } {
                throw new Error('unreachable');
              }
              close() {}
            },
          },
        }),
      })
    );
    expect(result.sqlite).toMatchObject({
      available: true,
      ok: false,
      loader: 'fake',
      error: 'disk I/O error',
    });
  });

  // A restricted runtime may lack APIs a laptop has: the step fails, the
  // rest still runs, and nothing throws.
  // Measured on Homey Self-hosted Server 13.5.4 (29-11-2026): memoryUsage
  // fails with ENOENT. The V8 heap and the peak resident size still work.
  it('falls back to the V8 heap and peak RSS when memoryUsage fails', async () => {
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const result = await runSelfTest(
      deps({
        memoryUsage: () => {
          throw enoent;
        },
      })
    );
    expect(result.memory).toEqual({
      source: 'v8',
      rssMb: null,
      heapUsedMb: 18,
      heapTotalMb: 28,
      externalMb: 1,
      maxRssMb: 70,
    });
    expect(result.errors).toEqual(['memoryUsage: ENOENT']);
  });

  it('uses the real V8 heap and peak RSS of this Node', async () => {
    const result = await runSelfTest(
      deps({
        memoryUsage: () => {
          throw new Error('ENOENT');
        },
        heapStatistics: undefined,
        resourceUsage: undefined,
      })
    );
    expect(result.memory?.source).toBe('v8');
    expect(result.memory?.heapUsedMb).toBeGreaterThan(0);
    expect(result.memory?.maxRssMb).toBeGreaterThan(0);
  });

  // A restricted runtime may lack APIs a laptop has: the step fails, the
  // rest still runs, and nothing throws.
  it('keeps going when Node or memory cannot be read at all', async () => {
    const result = await runSelfTest(
      deps({
        nodeVersion: () => {
          throw new Error('process.version unavailable');
        },
        memoryUsage: () => {
          throw new TypeError('process.memoryUsage is not a function');
        },
        heapStatistics: () => {
          throw new Error('no v8');
        },
        resourceUsage: () => {
          throw new Error('no getrusage');
        },
      })
    );
    expect(result.node).toEqual({ version: null, major: null });
    expect(result.memory).toBeNull();
    expect(result.errors).toEqual([
      'node: process.version unavailable',
      'resourceUsage: no getrusage',
      'memoryUsage: process.memoryUsage is not a function',
      'heapStatistics: no v8',
    ]);
    expect(result.userdata.ok).toBe(true);
    expect(result.sqlite.ok).toBe(true);
  });

  it('turns a /userdata step that never answers into an error', async () => {
    // A file system that never answers. (Until 0.2.0 this test raced a
    // real disk against a 0 ms limit, which a fast disk could win: it
    // failed once on the NUC, 30-11-2026.)
    const never = (): Promise<never> => new Promise<never>(() => undefined);
    const result = await runSelfTest(
      deps({
        stepTimeoutMs: 20,
        fs: { writeFile: never, readFile: never, unlink: never },
      })
    );
    expect(result.userdata.ok).toBe(false);
    expect(result.userdata.error).toMatch(/no answer after 20 ms/);
    // The other steps still ran.
    expect(result.sqlite.ok).toBe(true);
  });

  // The real loader, on the Node running the tests (laptop, NUC and CI all
  // run Node 24 or newer, where node:sqlite needs no flag).
  it('finds the real node:sqlite on this Node, without import()', async () => {
    expect(defaultLoadSqlite().loader).toBe('getBuiltinModule');
    const result = await runSelfTest(deps({ loadSqlite: undefined }));
    expect(result.sqlite.ok).toBe(true);
    expect(result.sqlite.version).toMatch(/^3\./);
  });
});

describe('formatSelfTestLine', () => {
  it('writes one Dutch line', async () => {
    const result = await runSelfTest(deps());
    expect(formatSelfTestLine(result, 'nl')).toBe(
      `${APP_NAME.nl} 0.1.0 gestart · Node v22.17.1 · geheugen 64 MB · /userdata ok · SQLite 3.50.1 ok`
    );
  });

  it('writes the peak RSS when the current RSS is unknown', async () => {
    const result = await runSelfTest(
      deps({
        memoryUsage: () => {
          throw new Error('ENOENT');
        },
      })
    );
    expect(formatSelfTestLine(result, 'nl')).toBe(
      `${APP_NAME.nl} 0.1.0 gestart · Node v22.17.1 · geheugen max 70 MB · /userdata ok · SQLite 3.50.1 ok`
    );
  });

  it('writes one English line with failures', async () => {
    const result = await runSelfTest(
      deps({
        userdataDir: path.join(dir, 'nope'),
        memoryUsage: () => {
          throw new Error('no');
        },
        heapStatistics: () => {
          throw new Error('no');
        },
        loadSqlite: () => {
          throw new Error('missing');
        },
      })
    );
    expect(formatSelfTestLine(result, 'en')).toBe(
      `${APP_NAME.en} 0.1.0 started · Node v22.17.1 · memory unknown · /userdata failed · SQLite missing`
    );
  });

  it('writes a short failure line with the step', () => {
    expect(
      formatSelfTestFailureLine('0.1.0', 'store', 'Invalid key', 'nl')
    ).toBe(`${APP_NAME.nl} 0.1.0 · zelftest mislukt bij store: Invalid key`);
    const long = formatSelfTestFailureLine(
      '0.1.0',
      'run',
      'x'.repeat(300),
      'en'
    );
    expect(long.length).toBeLessThan(220);
    expect(long.endsWith('...')).toBe(true);
  });
});
