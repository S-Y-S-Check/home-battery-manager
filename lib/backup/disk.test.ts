import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeCore } from '../../test/backup/fakes';
import { BACK, NOW, ready, WORK } from '../../test/backup/change-world';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import {
  atStart,
  fileOf,
  noteOf,
  READY_MS,
  startsPlain,
  type Note,
} from './change';
import { folderOf, troubleOf, type Disk } from './disk';
import type { CoreSide, SettingsStore } from './inside';

/** 0.7.2 [S]: the folder of the app, with real files and real databases. */

const sqlite = { DatabaseSync } as unknown as SqliteModule;
const NAME = `ems-${'a'.repeat(32)}`;
let dir: string;
let disk: Disk;
const at = (file: string): string => path.join(dir, file);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), 'hbm-disk-'));
  disk = folderOf(dir)!;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A database as the app makes it, with one value of one device in it. */
function make(file: string, meta: Record<string, string> = {}): void {
  const s = new SqliteStorage(sqlite, at(file));
  const signalId = s.ensureSignal(
    {
      key: 'dev/measure_power',
      deviceId: 'dev',
      capability: 'measure_power',
      deviceName: 'Washer',
      title: 'Power',
      units: 'W',
      kind: 'number' as never,
    },
    100
  );
  s.writeMinute({ ts: 60, ok: 1, failed: 0 }, [{ ts: 60, signalId, value: 1 }]);
  s.writeContext([
    { ts: 10, source: 'energy:day', key: 'day', value: '{"a":1}' },
    { ts: 5, source: 'energy:day', key: 'day', value: '{"a":0}' },
    { ts: 20, source: 'report:day', key: 'day', value: null },
    { ts: 30, source: 'energy:day', key: 'other', value: 'x' },
    { ts: 40, source: 'energy:day', key: 'day', value: 'late' },
  ]);
  for (const [k, v] of Object.entries(meta)) s.setMeta(k, v);
  s.close();
}

describe('a database that is open for a moment', () => {
  it('reads and writes the notes, and waits for the disk', () => {
    make('x.sqlite', { a: '1' });
    const asked: string[] = [];
    const { exec } = DatabaseSync.prototype;
    vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      asked.push(sql);
      return exec.call(this, sql);
    });
    disk.open('x.sqlite', db => {
      expect(db.get('a')).toBe('1');
      expect(db.get('b')).toBeNull();
      db.set('b', 'two');
      db.set('a', 'one');
    });
    expect(asked).toEqual(['PRAGMA synchronous=FULL']);
    disk.open('x.sqlite', db => {
      expect([db.get('a'), db.get('b')]).toEqual(['one', 'two']);
      expect(db.signals()).toBe(1);
    });
    // Closed again, so the file can get its name.
    disk.rename('x.sqlite', 'y.sqlite');
    expect(disk.list()).toEqual(['y.sqlite']);
  });

  it('a look writes nothing, and cannot', () => {
    make('x.sqlite', { a: '1' });
    const before = fs.readFileSync(at('x.sqlite'));
    expect(disk.open('x.sqlite', db => db.get('a'), true)).toBe('1');
    expect(() => disk.open('x.sqlite', db => db.set('a', '2'), true)).toThrow(
      /readonly/
    );
    expect(fs.readFileSync(at('x.sqlite')).equals(before)).toBe(true);
  });

  it('what does not read back as it was written is an error', () => {
    make('x.sqlite');
    const db = new DatabaseSync(at('x.sqlite'));
    db.exec(
      "CREATE TRIGGER t AFTER INSERT ON meta WHEN NEW.key = 'a' BEGIN UPDATE meta SET value = 'else' WHERE key = 'a'; END"
    );
    db.close();
    expect(() => disk.open('x.sqlite', d => d.set('a', '1'))).toThrow(
      'a reads back wrong'
    );
  });

  it('is closed after an error as well', () => {
    make('x.sqlite');
    expect(() =>
      disk.open('x.sqlite', () => {
        throw new Error('stop');
      })
    ).toThrow('stop');
    disk.remove('x.sqlite');
    expect(disk.list()).toEqual([]);
  });

  it('reads the days as the database of the app does', () => {
    make('x.sqlite');
    const s = new SqliteStorage(sqlite, at('x.sqlite'));
    const asks: Array<Parameters<SqliteStorage['readContextFor']>> = [
      [['energy:day'], 0, 1e12, 'day'],
      [['energy:day', 'report:day'], 0, 40],
      [['report:day'], 0, 1e12, 'day'],
      [['none'], 0, 1e12],
    ];
    const want = asks.map(a => s.readContextFor(...a));
    s.close();
    expect(want.map(r => r.length)).toEqual([3, 4, 1, 0]);
    disk.open('x.sqlite', db => {
      expect(
        asks.map(a => db.readContextFor(...a).map(r => ({ ...r })))
      ).toEqual(want);
    });
  });
});

describe('the files', () => {
  it('is it there, and how big, with what SQLite keeps beside it', () => {
    fs.writeFileSync(at('a.sqlite'), 'abc');
    fs.writeFileSync(at('a.sqlite-wal'), 'de');
    fs.writeFileSync(at('b.sqlite'), '');
    expect(disk.has('a.sqlite')).toBe(true);
    expect(disk.has('b.sqlite')).toBe(false); // empty: nothing is in it
    expect(disk.has('c.sqlite')).toBe(false);
    expect(disk.size('a.sqlite')).toBe(5);
    expect(disk.size('c.sqlite')).toBe(0);
    disk.flush('a.sqlite');
    disk.flushNames();
    expect(() => disk.flush('c.sqlite')).toThrow();
    disk.remove('a.sqlite');
    disk.remove('c.sqlite'); // not there: fine
    expect(disk.list()).toEqual(['b.sqlite']);
    expect(disk.free()).toBeGreaterThan(0);
    fs.rmSync(dir, { recursive: true });
    expect(disk.free()).toBeNull();
    disk.flushNames(); // never an error
    fs.mkdirSync(dir);
  });

  it('what is written is brought to the disk, and the names too', () => {
    const asked: string[] = [];
    vi.spyOn(fs, 'openSync').mockImplementation((file, how) => {
      asked.push(`open ${path.basename(String(file))} ${how}`);
      return 99;
    });
    vi.spyOn(fs, 'fsyncSync').mockImplementation(
      fd => void asked.push(`sync ${fd}`)
    );
    vi.spyOn(fs, 'closeSync').mockImplementation(
      fd => void asked.push(`close ${fd}`)
    );
    disk.flush('a.sqlite');
    expect(asked.splice(0)).toEqual([
      'open a.sqlite r+',
      'sync 99',
      'close 99',
    ]);
    // The folder itself: Windows, where the tests run, knows nothing of that.
    disk.flushNames();
    expect(asked).toEqual([
      `open ${path.basename(dir)} r`,
      'sync 99',
      'close 99',
    ]);
  });
});

describe('what is wrong with a database', () => {
  const error = (f: () => unknown): unknown => {
    try {
      f();
    } catch (e) {
      return e;
    }
    throw new Error('it worked');
  };
  const plenty = (): number => 1e9;
  const meta = (file: string) => () => disk.open(file, db => db.get('a'));

  it('no database, or a damaged one', () => {
    fs.writeFileSync(at('x.sqlite'), Buffer.alloc(9000, 7));
    expect(troubleOf(error(meta('x.sqlite')), plenty)).toBe('broken');
    make('y.sqlite');
    fs.truncateSync(at('y.sqlite'), 5000);
    expect(troubleOf(error(meta('y.sqlite')), plenty)).toBe('broken');
    expect(troubleOf(new Error('anything'), plenty)).toBe('broken');
  });

  it('held by another process', () => {
    make('x.sqlite');
    const other = new DatabaseSync(at('x.sqlite'));
    other.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
    expect(troubleOf(error(meta('x.sqlite')), plenty)).toBe('held');
    other.exec('COMMIT');
    other.close();
    expect(troubleOf({ errcode: 262 }, plenty)).toBe('held');
  });

  it('no room', () => {
    make('x.sqlite');
    const db = new DatabaseSync(at('x.sqlite'));
    db.exec('PRAGMA max_page_count=1');
    const full = error(() =>
      db.exec(`INSERT INTO meta VALUES ('big', '${'x'.repeat(90_000)}')`)
    );
    db.close();
    expect(troubleOf(full, plenty)).toBe('full');
    expect(troubleOf({ code: 'ENOSPC' }, plenty)).toBe('full');
    // SQLite cannot write, or cannot make the files beside it.
    for (const errcode of [10, 778, 14]) {
      expect(troubleOf({ errcode }, () => 1000)).toBe('full');
      expect(troubleOf({ errcode }, plenty)).toBe('broken');
      expect(troubleOf({ errcode }, () => null)).toBe('broken');
      expect(troubleOf({ errcode }, () => 5e6)).toBe('broken');
    }
    // A damaged one on a full disk is still a damaged one.
    expect(troubleOf({ errcode: 11 }, () => 1000)).toBe('broken');
  });
});

describe('the start of the app, on real files', () => {
  const kept = new Map<string, unknown>();
  const settings: SettingsStore = {
    get: k => structuredClone(kept.get(k) ?? null),
    set: (k, v) => void kept.set(k, structuredClone(v)),
    unset: k => void kept.delete(k),
  };
  const note = (file: string): Note =>
    disk.open(file, db => noteOf(db.get('restore')), true);
  const d = () => ({ settings, dir });
  beforeEach(() => {
    kept.clear();
    settings.set('dbName', NAME);
    settings.set('emsMode', 'shadow');
    settings.set('emsTone', 'plain');
  });

  it('nothing to do: known at a look, and nothing is written', () => {
    make(fileOf(NAME));
    const bytes = fs.readFileSync(at(fileOf(NAME)));
    expect(startsPlain(d())).toBe(true);
    expect(fs.readFileSync(at(fileOf(NAME))).equals(bytes)).toBe(true);
    make(fileOf(NAME), { restore: '' });
    expect(startsPlain(d())).toBe(true);
    kept.delete('dbName'); // a new installation
    expect(startsPlain(d())).toBe(true);
  });

  it('else the start has a look itself', () => {
    expect(startsPlain(d())).toBe(false); // the database is not there
    make(fileOf(NAME), { restore: '{}' });
    expect(startsPlain(d())).toBe(false);
    make(fileOf(NAME), { restore: '' });
    fs.writeFileSync(at(`hbm-${'e'.repeat(32)}.part-wal`), 'x');
    expect(startsPlain(d())).toBe(false); // a file is left over
    fs.rmSync(at(`hbm-${'e'.repeat(32)}.part-wal`));
    fs.writeFileSync(
      at(fileOf(NAME)),
      'no database, but long enough'.repeat(9)
    );
    expect(startsPlain(d())).toBe(false);
  });

  it('a Homey without SQLite: as it always was', async () => {
    fs.writeFileSync(at(WORK), 'x');
    vi.spyOn(process, 'getBuiltinModule').mockImplementation(() => {
      throw new Error('no such built-in module');
    });
    expect(folderOf(dir)).toBeNull();
    expect(startsPlain(d())).toBe(true);
    const core = fakeCore;
    const log = (): void => undefined;
    expect(
      await atStart({ ...d(), now: () => NOW, core, log, error: log })
    ).toBe('nothing');
  });

  it('changes over: the file gets its name, the settings and its note', async () => {
    const wait = {
      ...ready(),
      k: 'take' as const,
      step: 'ready' as const,
      untilMs: NOW + READY_MS,
    };
    make(fileOf(NAME), {
      liveDue: '',
      restore: JSON.stringify({ ...noteOf(null), wait }),
    });
    make(WORK, { backup: '{}', liveDue: 'homey/-1500' });
    fs.writeFileSync(at(`hbm-${'e'.repeat(32)}.pack`), 'x');
    const files: string[][] = [];
    const core: CoreSide = {
      ...fakeCore,
      KEEP: ['emsTone', 'weekStart'],
      merge: async (work, now) => {
        files.push([path.basename(work), path.basename(now)]);
        expect(fs.existsSync(work) && fs.existsSync(now)).toBe(true);
        return {
          did: 'merged',
          first: wait.first,
          firstDay: null,
          hole: null,
        };
      },
      settingsAfter: i => ({
        set: { emsTone: i.back.emsTone, emsMode: 'shadow' },
        unset: ['weekStart'],
        unrecorded: [],
        planned: null,
      }),
      sumOf: s => ({
        days: s.readContextFor(['energy:day'], 0, 1e12, 'day').length,
        kwh: 1,
        eur: null,
      }),
    };
    const errors: unknown[] = [];
    expect(
      await atStart({
        ...d(),
        now: () => NOW,
        core,
        log: () => undefined,
        error: (...a) => void errors.push(a),
      })
    ).toBe('changed');
    expect(errors).toEqual([]);
    expect(files).toEqual([[WORK, fileOf(NAME)]]);
    const name = settings.get('dbName') as string;
    expect(fs.readdirSync(dir).filter(f => !/-(wal|shm)$/.test(f))).toEqual(
      [fileOf(NAME), fileOf(name)].sort()
    );
    expect(settings.get('emsTone')).toBe(BACK.emsTone);
    expect(note(fileOf(name)).use).toMatchObject({
      step: 'trial',
      facts: { sum: { days: 3 }, file: ready().sum },
    });
    // The app itself opens it, with nothing owed to the battery.
    const s = new SqliteStorage(sqlite, at(fileOf(name)));
    expect(s.getMeta('liveDue')).toBe('');
    expect(s.listSignals()).toHaveLength(1);
    s.close();
    expect(startsPlain(d())).toBe(false);
  });

  it('something unknown goes wrong: the app starts all the same', async () => {
    make(fileOf(NAME));
    const errors: string[] = [];
    const did = await atStart({
      settings: {
        ...settings,
        get: () => {
          throw new Error('Homey says no');
        },
      },
      dir,
      now: () => NOW,
      core: fakeCore,
      log: () => undefined,
      error: (...a) => void errors.push(a.join(' ')),
    });
    expect(did).toBe('later');
    expect(errors.join()).toContain('Homey says no');
  });
});
