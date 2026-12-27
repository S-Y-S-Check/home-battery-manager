import { createHash, randomBytes } from 'node:crypto';
import { promises, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { SqliteStorage, type SqliteDatabase } from '../db/sqlite-storage';
import {
  App,
  house,
  live,
  OLD_BATTERY,
  oldShape,
  Shelf,
  sqlite,
  TICKED,
  ZONE,
} from '../../test/backup/house';
import {
  BackupError,
  checkFile,
  checkHere,
  type Checked,
  fileName,
  homeyCode,
  Intake,
  type Made,
  makeBackup,
  partOf,
  prepare,
  readHead,
  removeTemp,
  spanOf,
  TEMP_NAME,
  tempName,
  toDisk,
  translated,
} from './file';
import type { FileInside, FileLabel, Kept, OwnDevice } from './inside';
import { IN_FILE } from './lists';
import type { BackupFault } from './types';

const HOUR = 3600;
const DAY = 86_400;
/** Friday 4-12-2026, 00:00 in Amsterdam. */
const DEC4 = Date.parse('2026-12-03T23:00:00Z') / 1000;
const MADE_S = DEC4 + DAY + 2 * HOUR + 130;
const VERSION = '0.7.2';
const breathe = (): Promise<void> => Promise.resolve();

const shelf = new Shelf();
afterAll(() => shelf.clear());
afterEach(() => vi.restoreAllMocks());
/** What is left on the disk of a job. */
const left = (): string[] =>
  readdirSync(shelf.dir).filter(f => TEMP_NAME.test(f));
const query = (db: SqliteDatabase, sql: string): Record<string, unknown>[] =>
  db.prepare(sql).all() as Record<string, unknown>[];

const own: OwnDevice[] = [
  {
    id: OLD_BATTERY,
    kind: 'battery',
    name: 'Battery',
    codes: ['0123456789ab'],
    powers: { chargeW: 2400, dischargeW: 800 },
    sets: { order_base: '6', poll_interval: '10' },
  },
];
const settings: Kept = {
  weekStart: 'sun',
  emsGroup: { shared: true, plugs: ['plug'], intervene: true },
  emsMode: 'live',
  emsNoOther: true,
  emsTonight: { id: 'x' },
  dbName: 'ems-secret',
  liveByPage: true,
  roles: { current: { [`battery_meter:${OLD_BATTERY}`]: [] }, history: [] },
};
const make = (
  storage: SqliteStorage,
  more: Partial<Parameters<typeof makeBackup>[0]> = {}
): Promise<Made> =>
  makeBackup({
    storage,
    settings: key => settings[key] ?? null,
    own,
    dir: shelf.dir,
    version: VERSION,
    zone: ZONE,
    homey: homeyCode('home'),
    now: () => MADE_S * 1000,
    breathe,
    step: () => {},
    ...more,
  });
const wholeOf = async (made: Made): Promise<Buffer> =>
  Buffer.concat([
    await partOf(made, 0, 1000),
    await partOf(made, 1000, 70_000),
    await partOf(made, 71_000, 1e9),
  ]);

let app: SqliteStorage;
let made: Made;
let bytes: Buffer;
/** The database of a good file, unpacked. */
let good: Buffer;

beforeAll(async () => {
  app = shelf.db('app');
  await new App(app, house('file'), TICKED, DEC4 + 21 * HOUR).until(MADE_S);
  app.setMeta('liveDue', 'homey/2400');
  app.setMeta('restore', `{"wait":null,"was":"${'secret-'.repeat(3000)}"}`);
  app.setMeta('sunHold', '{"st":{"phase":"on"},"rows":[],"days":[1],"b":{}}');
  app.setMeta('peakShave', 'broken');
  app.setMeta('cold_learned', '{"a":1}');
  app.setMeta('ownBatteries', `["${OLD_BATTERY}"]`);
  app.writeContext([
    {
      ts: DEC4,
      source: 'energy:day',
      key: 'day',
      value: '{"v":2,"date":"2026-12-04","quarters":12,"houseKwh":3.25}',
    },
    { ts: DEC4, source: 'battery:eff', key: OLD_BATTERY, value: 'x' },
  ]);
  made = await make(app);
  bytes = await wholeOf(made);
  good = zlib.gunzipSync(bytes.subarray(made.head.length));
}, 60_000);

/** As the app does with it: the first bytes, the parts, the check. */
async function takeIn(file: Buffer): Promise<Checked> {
  const head = readHead(file.subarray(0, 8192), file.length, VERSION);
  const intake = await Intake.open(shelf.dir, head);
  try {
    while (intake.got < intake.size) {
      const at = intake.got;
      await intake.put(at, file.subarray(at, at + 200_000));
      if (intake.got === at) break;
    }
    return await checkFile(intake, { breathe, step: () => {} });
  } catch (error) {
    await intake.drop();
    throw error;
  }
}
/** What is wrong with it, or 'good'; nothing of it stays behind either way. */
async function verdict(file: Buffer): Promise<string> {
  let said: string;
  const before = left();
  try {
    const { work } = await takeIn(file);
    await removeTemp(work.replace(/\.work$/, ''));
    said = 'good';
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    // The reason too: a file can be damaged in more ways than one meant.
    said = error.message;
  }
  expect(left()).toEqual(before);
  return said;
}

/** A file made by hand of a changed database, with a label that fits again. */
function craft(
  change: ((db: SqliteDatabase) => void) | null,
  label: Partial<Record<keyof FileLabel, unknown>> = {},
  zip: (raw: Buffer) => Buffer = raw => zlib.gzipSync(raw, { level: 1 })
): Buffer {
  const file = shelf.at('hand');
  writeFileSync(file, good);
  const db = new sqlite.DatabaseSync(file);
  change?.(db);
  const rows = { ...made.label.rows };
  for (const table of Object.keys(rows)) {
    try {
      rows[table] = Number(
        query(db, `SELECT count(*) AS n FROM ${table}`)[0]!.n
      );
    } catch {
      // that table is not there any more
    }
  }
  const all = { ...made.label, rows, ...label };
  // The label inside goes with it, unless it is the change itself.
  const note = query(db, "SELECT value FROM meta WHERE key = 'backup'")[0];
  if (note !== undefined && label.bytes !== -1) {
    const inside = JSON.parse(String(note.value)) as FileInside;
    db.prepare("UPDATE meta SET value = ? WHERE key = 'backup'").run(
      JSON.stringify({ ...inside, label: all })
    );
  }
  db.close();
  const raw = readFileSync(file);
  const packed = zip(raw);
  const outside = {
    full: raw.length,
    sha256: createHash('sha256').update(packed).digest('hex'),
    ...label,
    rows: label.rows ?? rows,
    bytes: packed.length,
  };
  return Buffer.concat([
    Buffer.from(
      `HBM-BACK-UP 1\n${JSON.stringify({ ...made.label, ...outside })}\n`
    ),
    packed,
  ]);
}
const inside = (change: (x: FileInside & Record<string, unknown>) => void) =>
  craft(db => {
    const note = query(db, "SELECT value FROM meta WHERE key = 'backup'")[0]!;
    const x = JSON.parse(String(note.value)) as FileInside &
      Record<string, unknown>;
    change(x);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'backup'").run(
      JSON.stringify(x)
    );
  });

/** Pages that are free, as when old minutes went away. */
const freed = (db: SqliteDatabase): void =>
  db.exec('PRAGMA secure_delete=OFF; DELETE FROM raw; DELETE FROM quarter');
/** The first page of an index, or of the list of free pages. */
function placeOf(
  raw: Buffer,
  index: string | null
): { page: number; size: number } {
  let page = raw.readUInt32BE(32);
  if (index !== null) {
    const file = shelf.at('look');
    writeFileSync(file, raw);
    const db = new sqlite.DatabaseSync(file);
    const sql = `SELECT rootpage AS n FROM sqlite_schema WHERE name = '${index}'`;
    page = Number(query(db, sql)[0]!.n);
    db.close();
  }
  expect(page).toBeGreaterThan(1);
  return { page, size: raw.readUInt16BE(16) };
}
/** That page is broken. */
function broken(raw: Buffer, index: string | null): Buffer {
  const { page, size } = placeOf(raw, index);
  const from = (page - 1) * size;
  return Buffer.from(raw).fill(0x5a, from, from + 64);
}

/** Every bit of work is enough for a rest. */
function slow(): void {
  let ms = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (ms += 30));
}
/** Counts per function that rests. */
function who(rests: Map<string, number>): void {
  const stack = new Error().stack ?? '';
  const name = [...stack.matchAll(/at (?:async )?([\w.]+) /g)]
    .map(([, x]) => x!)
    .find(x => !/^who$|breathe|step|inParts/.test(x))!;
  rests.set(name, (rests.get(name) ?? 0) + 1);
}

describe('making a back-up', () => {
  it('gives one file that says what it is, by eye too', async () => {
    const [first, second] = bytes.subarray(0, 4000).toString().split('\n');
    expect(first).toBe('HBM-BACK-UP 1');
    const label = JSON.parse(second!) as FileLabel;
    expect(label).toEqual(made.label);
    expect(label).toMatchObject({
      app: 'nl.syscheck.ems',
      v: VERSION,
      form: 1,
      schema: 1,
      madeMs: MADE_S * 1000,
      zone: ZONE,
      span: { days: 2, from: '2026-12-04', to: '2026-12-05' },
      // Whole days of before the day of the back-up.
      sum: { days: 1, kwh: 3.3, eur: null },
    });
    expect(label.homey).toMatch(/^[0-9a-f]{64}$/);
    expect(label.rows.minute).toBe(5 * 60 + 3);
    expect(label.full).toBe(good.length);
    expect(bytes.length).toBe(made.size);
    expect(fileName(label)).toBe('HBM-back-up-2026-12-05.hbm');
    // Nobody can guess where it stands, and no other file is left.
    expect(path.basename(made.file)).toMatch(/^hbm-[0-9a-f]{32}\.pack$/);
    expect(left()).toEqual([path.basename(made.file)]);
  });

  it('[S] keeps out what steers, what goes on, and every secret', () => {
    const file = shelf.at('look');
    writeFileSync(file, good);
    const db = new sqlite.DatabaseSync(file);
    const notes = new Map(
      query(db, 'SELECT key, value FROM meta').map(r => [
        String(r.key),
        String(r.value),
      ])
    );
    db.close();
    const x = JSON.parse(notes.get('backup')!) as FileInside;
    notes.delete('backup');
    expect([...notes.keys()].filter(key => !IN_FILE.has(key))).toEqual([]);
    expect(notes.has('cold_learned')).toBe(true);
    // The days, not what it was doing; and no broken note.
    expect(JSON.parse(notes.get('sunHold')!)).toEqual({
      st: {},
      rows: [],
      days: [1],
    });
    expect(notes.has('peakShave')).toBe(false);
    expect(Object.keys(x.settings).sort()).toEqual([
      'emsGroup',
      'roles',
      'weekStart',
    ]);
    expect(x.settings.emsGroup).toEqual({
      shared: true,
      plugs: ['plug'],
      intervene: false,
    });
    // Only told.
    expect([x.intervene, x.live]).toEqual([true, true]);
    expect(x.own).toEqual(own);
    expect(good.includes('ems-secret')).toBe(false);
    expect(good.includes('homey/2400')).toBe(false);
    // Nor in what SQLite has thrown away but not wiped.
    expect(good.includes('secret-secret')).toBe(false);
  });

  it('changes nothing of the app, that goes on writing', async () => {
    const was = app.stats().tables;
    let n = 0;
    const more = await make(app, {
      breathe: async () => {
        app.writeEvent({ ts: MADE_S + n, kind: 'x', text: `${n++}` });
      },
    });
    expect(n).toBeGreaterThan(0);
    expect(app.stats().tables.raw).toEqual(was.raw);
    expect(app.getMeta('liveDue')).toBe('homey/2400');
    await removeTemp(more.file.replace(/\.pack$/, ''));
  });

  it('leaves out rows of a clock that was wrong: they would spoil it', async () => {
    app.writeEvent({ ts: 60, kind: 'x', text: 'in 1970' });
    app.writeEvent({ ts: MADE_S + DAY, kind: 'x', text: 'tomorrow' });
    app.writeMinute({ ts: 120, ok: 1, failed: 0 }, []);
    const file = await make(app);
    expect(file.label.span.from).toBe('2026-12-04');
    const all = await wholeOf(file);
    await removeTemp(file.file.replace(/\.pack$/, ''));
    expect(await verdict(all)).toBe('good');
    app.connection().exec('DELETE FROM minute WHERE ts = 120');
  });

  it('of a database of the first versions as well', async () => {
    oldShape(shelf.at('old'));
    // Until the app opened it: as it is on a disk without room for an index.
    const db = new sqlite.DatabaseSync(shelf.at('old'));
    db.exec(
      `INSERT INTO minute VALUES (${DEC4}, 1, 0); INSERT INTO context VALUES (${DEC4}, 'a', 'b', 'c')`
    );
    const file = await make({ connection: () => db } as SqliteStorage);
    db.close();
    expect(file.label.rows).toMatchObject({
      minute: 1,
      context: 1,
      insights: 0,
    });
    expect(await verdict(await wholeOf(file))).toBe('good');
    await removeTemp(file.file.replace(/\.pack$/, ''));
  });

  it('stops when it is told to, and leaves nothing behind', async () => {
    slow(); // a fast computer is ready before its second rest
    const before = left();
    let n = 0;
    await expect(
      make(app, {
        breathe: async () => {
          if (++n > 1) throw new Error('enough');
        },
        step: step => {
          if (step === 'pack') n = 5;
        },
      })
    ).rejects.toThrow('enough');
    await expect(
      make(app, { dir: path.join(shelf.dir, 'not there') })
    ).rejects.toThrow();
    expect(left()).toEqual(before);
  });

  it('stops while much is still in hand', async () => {
    const before = left();
    const big = shelf.db('big');
    await live(big, house('big'), TICKED, MADE_S - HOUR, MADE_S);
    // Nothing of this gets any smaller: zlib has more ready than is taken.
    big.writeContext(
      Array.from({ length: 40 }, (_, i) => ({
        ts: MADE_S - i,
        source: 'x',
        key: 'y',
        value: randomBytes(48_000).toString('base64'),
      }))
    );
    let ms = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (ms += 30));
    let packs = false;
    await expect(
      make(big, {
        step: step => {
          packs = step === 'pack';
        },
        breathe: async () => {
          if (!packs) return;
          await new Promise(r => setTimeout(r, 100));
          throw new Error('enough');
        },
      })
    ).rejects.toThrow('enough');
    expect(left()).toEqual(before);
  });

  it.each([
    ['the index that only makes it faster', 'context_key'],
    ['the list of free pages', null],
  ])('of a database with a damaged page is none: %s', async (_, index) => {
    // The app itself does not notice: it reads and writes as before.
    const file = shelf.at(`damaged ${index}`);
    writeFileSync(file, good);
    const db = new sqlite.DatabaseSync(file);
    if (index === null) freed(db);
    db.close();
    writeFileSync(file, broken(readFileSync(file), index));
    await expect(make(shelf.db(`damaged ${index}`))).rejects.toThrow(
      /free pages|malformed/
    );
    expect(left()).toEqual([path.basename(made.file)]);
  });

  it('[S] is on the disk, not only on its way there', async () => {
    const did: string[] = [];
    let fault: string | null = null;
    const handle = {
      sync: async () => {
        did.push('sync');
        if (fault !== null) throw new Error(fault);
      },
      close: async () => void did.push('close'),
    };
    vi.spyOn(promises, 'open').mockImplementation(
      async () => handle as unknown as FileHandle
    );
    await toDisk('x');
    expect(did).toEqual(['sync', 'close']);
    fault = 'EIO';
    await expect(toDisk('x')).rejects.toThrow('EIO');
    expect(did).toEqual(['sync', 'close', 'sync', 'close']);
  });

  it('rests after the copy, whatever it is after it', async () => {
    // Nothing takes any time here, so there is no other rest.
    vi.spyOn(performance, 'now').mockReturnValue(5);
    const steps: string[] = [];
    const file = await make(app, {
      step: (step, pct) => void steps.push(`${step} ${pct}`),
      breathe: async () => void steps.push('rest'),
    });
    expect(steps.slice(0, 3)).toEqual(['copy null', 'rest', 'pack 0']);
    expect(steps.filter(x => x === 'rest')).toHaveLength(1);
    await removeTemp(file.file.replace(/\.pack$/, ''));
  });

  it('rests in every stage of it', async () => {
    slow();
    const rests = new Map<string, number>();
    const file = await make(app, { breathe: async () => who(rests) });
    // After the notes, and after each of the eight tables with a time.
    expect(rests.get('settle')).toBe(9);
    expect(rests.get('lookThrough')).toBeGreaterThanOrEqual(8);
    expect(rests.get('through')).toBeGreaterThan(0);
    await removeTemp(file.file.replace(/\.pack$/, ''));
  });

  it('gives any part of it, and never another one', async () => {
    expect(await partOf(made, -5, 20_000)).toHaveLength(0);
    expect(await partOf(made, made.size, 10)).toHaveLength(0);
    expect(await partOf(made, made.size + 5, 10)).toHaveLength(0);
    expect(await partOf(made, made.size - 3, 10)).toEqual(bytes.subarray(-3));
    const at = made.head.length;
    for (const [from, most] of [
      [0, 5],
      [at - 5, 5],
      [at - 5, 10],
      [at, 5],
    ] as const) {
      expect(await partOf(made, from, most)).toEqual(
        bytes.subarray(from, from + most)
      );
    }
    // Something took a piece of it off the disk.
    const file = shelf.at('short');
    writeFileSync(file, readFileSync(made.file).subarray(0, 100));
    await expect(partOf({ ...made, file }, at + 50, 100)).rejects.toThrow(
      'shorter'
    );
  });

  it('tells how far it is', async () => {
    const seen: string[] = [];
    const file = await make(app, {
      step: (step, pct) => seen.push(`${step} ${pct}`),
    });
    expect([seen[0], seen[1], seen.at(-1)]).toEqual([
      'copy null',
      'pack 0',
      'pack 100',
    ]);
    await removeTemp(file.file.replace(/\.pack$/, ''));
  });
});

describe('the days in a database', () => {
  it('those that are summarised, and the ones after that', () => {
    const s = shelf.db('span');
    const span = () => spanOf(s.connection(), ZONE, DEC4 + 9 * DAY);
    expect(span()).toBeNull();
    s.writeMinute({ ts: DEC4 + 3 * DAY + HOUR, ok: 1, failed: 0 }, []);
    const one = { days: 1, from: '2026-12-07', to: '2026-12-07' };
    expect(span()).toEqual(one);
    // A minute before midnight, and the first one of the day after it.
    s.writeMinute({ ts: DEC4 + 4 * DAY - 60, ok: 1, failed: 0 }, []);
    expect(span()).toEqual(one);
    s.writeMinute({ ts: DEC4 + 4 * DAY, ok: 1, failed: 0 }, []);
    expect(span()).toEqual({ ...one, days: 2, to: '2026-12-08' });
    s.connection().exec(
      `INSERT INTO day (ts, signal_id, n) VALUES (${DEC4}, 1, 5), (${DEC4}, 2, 5)`
    );
    s.setMeta('sum_day_next', String(DEC4 + DAY));
    expect(span()).toEqual({ days: 3, from: '2026-12-04', to: '2026-12-08' });
  });
});

describe('the first bytes of a file', () => {
  const head = (text: string | Buffer, size = 1e6): BackupFault | null => {
    try {
      readHead(Buffer.from(text as string), size, VERSION);
      return null;
    } catch (error) {
      return (error as BackupError).fault;
    }
  };
  it('say what it is not', () => {
    expect(head('')).toEqual({ code: 'not_ours' });
    expect(head(randomBytes(5000))).toEqual({ code: 'not_ours' });
    expect(head('SQLite format 3\0')).toEqual({ code: 'not_ours' });
    expect(head('time,ts,signal,device\n1,2,3,4\n')).toEqual({
      code: 'export',
    });
    expect(head('\ufeff"time";"ts";"signal"\n')).toEqual({ code: 'export' });
    expect(head('timetable of the bus\n')).toEqual({ code: 'not_ours' });
    expect(head('HBM-BACK-UP 2\n{}\n')).toEqual({ code: 'newer', v: null });
    expect(head('HBM-BACK-UP 1\n{"app":')).toEqual({ code: 'damaged' });
    expect(head('HBM-BACK-UP 1\nnothing\n')).toEqual({ code: 'damaged' });
    for (const none of ['{}', 'null', '5', '[]']) {
      expect(head(`HBM-BACK-UP 1\n${none}\n`)).toEqual({ code: 'damaged' });
    }
    expect(new BackupError({ code: 'not_ours' }).message).toBe('not_ours');
  });
  it('say how much is missing', () => {
    expect(head(bytes.subarray(0, 8192), bytes.length)).toBeNull();
    expect(head(bytes.subarray(0, 8192), bytes.length - 1)).toEqual({
      code: 'half',
      missingMb: 1,
    });
    expect(head(bytes.subarray(0, 8192), bytes.length + 1)).toEqual({
      code: 'damaged',
    });
  });
  it('a database of later is refused, a later app is not', () => {
    const file = (label: object): Buffer => craft(null, label);
    expect(head(file({ schema: 2, v: '0.9.0' }))).toEqual({
      code: 'newer',
      v: '0.9.0',
    });
    const later = (v: string): boolean => {
      const f = file({ v });
      return readHead(f.subarray(0, 8192), f.length, VERSION).later;
    };
    expect(['0.7.1', '0.7.2', '0.7.3', '0.10.0', '1.0.0'].map(later)).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);
  });
  it.each([
    ['app', 'com.other'],
    ['v', 'x'],
    ['form', 2],
    ['schema', '1'],
    ['madeMs', -1],
    ['zone', 5],
    ['homey', 'x'],
    ['span', { days: 1 }],
    ['sum', { days: 1, kwh: 'a', eur: 1 }],
    ['rows', { day: 1 }],
    ['full', null],
    ['sha256', 'x'],
  ])('a label with a wrong %s is damaged', (key, value) => {
    const text = JSON.stringify({ ...made.label, [key]: value });
    expect(head(`HBM-BACK-UP 1\n${text}\n`)).toEqual({ code: 'damaged' });
  });
});

describe('only where it was made', () => {
  const here = { homey: homeyCode('home'), zone: ZONE, nowMs: MADE_S * 1000 };
  const fault = (over: Partial<typeof here>, label: object = {}) => {
    try {
      checkHere({ ...made.label, ...label }, { ...here, ...over });
      return null;
    } catch (error) {
      return (error as BackupError).fault;
    }
  };
  it('the same Homey, the same clock', () => {
    expect(fault({})).toBeNull();
    expect(fault({ homey: homeyCode('other') })).toEqual({
      code: 'other_homey',
    });
    // Not known on one of the sides: its devices tell it later.
    expect(fault({ homey: null })).toBeNull();
    expect(fault({}, { homey: null })).toBeNull();
    expect(homeyCode(null)).toBeNull();
    expect(homeyCode('')).toBeNull();
    expect(fault({ zone: 'Europe/London' })).toEqual({
      code: 'other_zone',
      zone: ZONE,
    });
    expect(fault({ nowMs: here.nowMs - 60_000 })).toBeNull();
    expect(fault({ nowMs: here.nowMs - 10 * 60_000 })).toEqual({
      code: 'future',
    });
  });
});

describe('a file that comes in', () => {
  it('in parts: twice, or too far ahead, changes nothing', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    const part = (at: number, n: number): Promise<number> =>
      i.put(at, bytes.subarray(at, at + n));
    const { start } = head;
    expect([i.got, i.size]).toEqual([start, bytes.length]);
    expect(await part(start, 100)).toBe(start + 100);
    expect(await part(start, 100)).toBe(start + 100);
    expect(await part(start + 200, 100)).toBe(start + 100);
    expect(await part(-1, 100)).toBe(start + 100);
    expect(await i.put(start + 100, Buffer.alloc(0))).toBe(start + 100);
    // More than there can be.
    expect(await i.put(start + 100, Buffer.alloc(bytes.length))).toBe(
      start + 100
    );
    // Two at the same time: one after the other.
    expect(
      await Promise.all([part(start + 100, 50), part(start + 150, 50)])
    ).toEqual([start + 150, start + 200]);
    await expect(
      checkFile(i, { breathe, step: () => {} })
    ).rejects.toMatchObject({ fault: { code: 'damaged' } });
    await i.drop();
    expect(await part(start + 200, 50)).toBe(start + 200);
  });

  it('is good when it is what was made', async () => {
    const steps: number[] = [];
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    await i.put(head.start, bytes.subarray(head.start));
    const c = await checkFile(i, { breathe, step: pct => steps.push(pct) });
    expect(readFileSync(c.work).equals(good)).toBe(true);
    expect(c.inside).toEqual({
      label: made.label,
      settings: {
        weekStart: 'sun',
        roles: settings.roles,
        emsGroup: { shared: true, plugs: ['plug'], intervene: false },
      },
      own,
      intervene: true,
      live: true,
    });
    expect([...c.devices].sort()).toEqual(['own-bat', 'p1', 'plug']);
    expect(steps.at(-1)).toBe(100);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // Only what is unpacked is still there.
    expect(left().filter(f => f.includes(path.basename(i.base)))).toEqual([
      path.basename(c.work),
    ]);
    await removeTemp(i.base);
  });

  it.each<[string, () => Buffer, string]>([
    ['made by hand', () => craft(null), 'good'],
    ['of an older version', () => craft(null, { v: '0.7.1' }), 'good'],
    ['of a later version', () => craft(null, { v: '0.8.0' }), 'good'],
    [
      'without the index that only makes it faster',
      () => craft(db => db.exec('DROP INDEX context_key')),
      'good',
    ],
    [
      'a meter that counts in Wh: a large number is no long text',
      () => craft(db => db.exec('UPDATE raw SET value = 98765432')),
      'good',
    ],
    [
      'one bit fell over',
      () => {
        const b = Buffer.from(bytes);
        b[b.length >> 1]! ^= 1;
        return b;
      },
      'damaged: sum',
    ],
    [
      'devices that are none: then it has none',
      () => inside(x => (x.own = 5 as never)),
      'good',
    ],
    ['cut off in the label', () => bytes.subarray(0, 300), 'damaged: no label'],
    [
      'other numbers of rows than it says',
      () => craft(null, { rows: { ...made.label.rows, day: 1 } }),
      'damaged: rows',
    ],
    [
      'unpacks to more',
      () => craft(null, { full: 1000 }),
      'damaged: unpacks to more than it says',
    ],
    [
      'unpacks to less',
      () => craft(null, { full: 9e14 }),
      'damaged: unpacks to less than it says',
    ],
    [
      'a bomb: 200 MB of nothing',
      () => craft(null, { full: 5e6 }, () => zlib.gzipSync(Buffer.alloc(2e8))),
      'damaged: unpacks to more than it says',
    ],
    [
      'not packed',
      () => craft(null, {}, raw => raw.subarray(0, 9000)),
      'damaged: Z_DATA_ERROR',
    ],
    [
      'nothing in it at all',
      () => craft(null, { full: 0 }, () => Buffer.alloc(0)),
      'damaged: Z_BUF_ERROR',
    ],
    [
      'no database in it',
      () => craft(null, { full: 5000 }, () => zlib.gzipSync(randomBytes(5000))),
      'damaged: file is not a database',
    ],
    [
      'pages of the database that are broken',
      () =>
        craft(null, {}, raw => {
          const b = Buffer.from(raw);
          b.fill(255, b.length >> 1, b.length - 5000);
          return zlib.gzipSync(b);
        }),
      'damaged: database disk image is malformed',
    ],
    [
      'a trigger that empties a table',
      () =>
        craft(db =>
          db.exec(
            'CREATE TRIGGER t AFTER INSERT ON minute BEGIN DELETE FROM day; END'
          )
        ),
      'damaged: tables',
    ],
    [
      'a view in the place of a table',
      () =>
        craft(db =>
          db.exec(
            "DROP TABLE event; CREATE VIEW event AS SELECT 1 AS ts, 'x' AS kind, 'x' AS text, NULL AS data"
          )
        ),
      'damaged: tables',
    ],
    [
      'a table more',
      () => craft(db => db.exec('CREATE TABLE more (a)')),
      'damaged: tables',
    ],
    [
      'a table less',
      () => craft(db => db.exec('DROP TABLE insights')),
      'damaged: tables',
    ],
    [
      'a column that calculates',
      () =>
        craft(db => db.exec("ALTER TABLE event ADD COLUMN z DEFAULT ('a')")),
      'damaged: tables',
    ],
    [
      'an index more',
      () => craft(db => db.exec('CREATE INDEX i ON day (n)')),
      'damaged: tables',
    ],
    [
      'no settings',
      () => craft(db => db.exec("DELETE FROM meta WHERE key = 'backup'")),
      'damaged: no settings in it',
    ],
    [
      'settings that are none',
      () => inside(x => (x.settings = 5 as never)),
      'damaged: settings',
    ],
    [
      'settings of 2 MB',
      () => inside(x => (x.settings.weekStart = 'x'.repeat(2e6))),
      'damaged: too much in the notes',
    ],
    [
      'notes of 9 MB',
      () =>
        craft(db =>
          db.exec(
            "INSERT INTO meta VALUES ('cold', hex(zeroblob(4500000))) ON CONFLICT DO NOTHING"
          )
        ),
      'damaged: too much in the notes',
    ],
    [
      'a text of 5 MB',
      () =>
        craft(db =>
          db.exec(
            `INSERT INTO context VALUES (${DEC4}, 'a', 'b', hex(zeroblob(2500000)))`
          )
        ),
      'damaged: a text is too long',
    ],
    [
      'another Homey inside than on the label',
      () => {
        const other = homeyCode('other');
        const f = craft(null, { homey: other });
        return Buffer.concat([
          Buffer.from(f.toString('latin1', 0, 4000).split('\n')[0] + '\n'),
          Buffer.from(
            JSON.stringify({
              ...(JSON.parse(
                f.subarray(14, f.indexOf(10, 14)).toString()
              ) as object),
              homey: made.label.homey,
            }) + '\n'
          ),
          f.subarray(f.indexOf(10, 14) + 1),
        ]);
      },
      'damaged: another label inside',
    ],
    [
      'another form of the database than it says',
      () =>
        craft(db =>
          db.exec("UPDATE meta SET value = '7' WHERE key = 'schema_version'")
        ),
      'damaged: schema',
    ],
    [
      'a time of 1970',
      () =>
        craft(db => db.exec("INSERT INTO event VALUES (5, 'a', 'b', NULL)")),
      'damaged: times',
    ],
    [
      'a time of later',
      () =>
        craft(db =>
          db.exec(`INSERT INTO minute VALUES (${MADE_S + 600}, 1, 0)`)
        ),
      'damaged: times',
    ],
    [
      'a time that is no number',
      () =>
        craft(db => db.exec("INSERT INTO event VALUES ('z', 'a', 'b', NULL)")),
      'damaged: times',
    ],
    [
      'a signal with a number of billions',
      () =>
        craft(db => db.exec('UPDATE signal SET id = 5000000000 WHERE id = 1')),
      'damaged: numbers',
    ],
    [
      'a signal without a number',
      () => craft(db => db.exec('UPDATE signal SET id = 0 WHERE id = 1')),
      'damaged: numbers',
    ],
    [
      'a million devices',
      () =>
        craft(db =>
          db.exec(
            `WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM n WHERE i < 30000) INSERT INTO signal SELECT i, 'k' || i, 'd', 'c', 'n', 't', NULL, 'gauge', 1, 1 FROM n`
          )
        ),
      'damaged: numbers',
    ],
    [
      'a name of 2 MB',
      () =>
        craft(db =>
          db.exec(
            'UPDATE signal SET title = hex(zeroblob(1000000)) WHERE id = 1'
          )
        ),
      'damaged: numbers',
    ],
    [
      'of a later version, with an index more: this one can not read it',
      () => craft(db => db.exec('CREATE INDEX i ON day (n)'), { v: '0.8.0' }),
      'newer: tables',
    ],
    [
      'the index that only makes it faster is broken',
      () => craft(null, {}, raw => zlib.gzipSync(broken(raw, 'context_key'))),
      'damaged: database disk image is malformed',
    ],
    [
      'the index that only makes it faster misses a row',
      () =>
        craft(null, {}, raw => {
          const { page, size } = placeOf(raw, 'context_key');
          const less = shelf.at('less');
          writeFileSync(less, raw);
          const db = new sqlite.DatabaseSync(less);
          db.exec("DELETE FROM context WHERE source = 'battery:eff'");
          db.close();
          const from = (page - 1) * size;
          const b = Buffer.from(raw);
          readFileSync(less).copy(b, from, from, from + size);
          return zlib.gzipSync(b);
        }),
      'damaged: an index',
    ],
    [
      'the list of free pages is broken',
      () => craft(freed, {}, raw => zlib.gzipSync(broken(raw, null))),
      'damaged: free pages',
    ],
    [
      'billions given out',
      () =>
        craft(db =>
          db.exec("INSERT INTO meta VALUES ('signal_id_top', '5000000000')")
        ),
      'damaged: numbers',
    ],
  ])('%s', async (_, file, want) => {
    expect(await verdict(file())).toBe(want);
  });

  it('[S] of who wants the battery to move: only choices come through', async () => {
    const file = inside(x => {
      Object.assign(x.settings, {
        emsMode: 'live',
        emsNoOther: true,
        emsPlanned: [{ id: 'a' }],
        dbName: `ems-${'a'.repeat(32)}`,
        emsGroup: { shared: true, intervene: true },
        ['constructor']: 1,
      });
      x.own = [
        ...x.own,
        null as never,
        { id: 5 as never, kind: 'plug', name: 'x', codes: [] },
        { id: '../../etc', kind: 'battery', name: 'x', codes: [] },
        { id: 'a', kind: 'other' as never, name: 'x', codes: [] },
        { id: 'c', kind: 'pv', name: 'y', codes: 5 as never },
        {
          id: 'b',
          kind: 'plug',
          name: 5 as never,
          codes: [5 as never, 'c'],
          powers: { chargeW: 1e9, dischargeW: 5 },
          sets: { order_base: '6' },
        },
        {
          id: 'd',
          kind: 'p1meter',
          name: 'm',
          codes: [],
          sets: {
            host: '192.0.2.7',
            read_interval: 'x'.repeat(21),
            phase_capacity: '3'.repeat(20),
          },
        },
        { id: 'e', kind: 'p1meter', name: 'm', codes: [], sets: 5 as never },
      ];
    });
    const { work, inside: got } = await takeIn(file);
    expect(got.settings).toEqual({
      weekStart: 'sun',
      roles: settings.roles,
      emsGroup: { shared: true, intervene: false },
    });
    expect(got.own).toEqual([
      ...own,
      { id: 'c', kind: 'pv', name: 'y', codes: [] },
      { id: 'b', kind: 'plug', name: '5', codes: ['c'], sets: {} },
      {
        id: 'd',
        kind: 'p1meter',
        name: 'm',
        codes: [],
        sets: { phase_capacity: '3'.repeat(20) },
      },
      { id: 'e', kind: 'p1meter', name: 'm', codes: [] },
    ]);
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('tells how far the check is', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    await i.put(head.start, bytes.subarray(head.start));
    const pct: number[] = [];
    const step = (x: number): void => void pct.push(x);
    const { work } = await checkFile(i, { breathe, step });
    expect(pct).toEqual([...pct].sort((a, b) => a - b));
    // The sum, the unpacking, and every table.
    expect(pct).toEqual(expect.arrayContaining([10, 50, 100]));
    expect(pct[0]).toBeLessThanOrEqual(10);
    expect(pct.filter(x => x > 50).length).toBeGreaterThanOrEqual(8);
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('rests in every stage of the check, and lets the file say nothing itself', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    await i.put(head.start, bytes.subarray(head.start));
    const proto = sqlite.DatabaseSync.prototype as { exec(q: string): void };
    const { exec } = proto;
    const said: string[] = [];
    vi.spyOn(proto, 'exec').mockImplementation(function (
      this: object,
      q: string
    ) {
      said.push(q);
      exec.call(this, q);
    });
    const rests = new Map<string, number>();
    const close = vi.spyOn(SqliteStorage.prototype, 'close');
    slow();
    const { work } = await checkFile(i, {
      breathe: async () => who(rests),
      step: () => {},
    });
    // The file is one part of the sum.
    expect(rests.get('checkFile')).toBe(1);
    expect(rests.get('through')).toBeGreaterThan(0);
    expect(rests.get('lookThrough')).toBeGreaterThanOrEqual(8);
    expect(said.join()).toContain('trusted_schema=OFF');
    expect(said.join()).toContain('cell_size_check=ON');
    // The one of its own that it was compared with.
    expect(close).toHaveBeenCalledTimes(1);
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('with thousands of devices: a hundred is enough', async () => {
    const { work, inside: got } = await takeIn(
      inside(x => {
        x.own = Array.from({ length: 3000 }, (_, i) => ({
          id: `p${i}`,
          kind: 'plug' as const,
          name: '',
          codes: Array.from({ length: 50 }, () => 'c'),
        }));
      })
    );
    expect(got.own).toHaveLength(100);
    expect(got.own[0]!.codes).toHaveLength(10);
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('that was dropped takes nothing any more', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    const at = await i.put(
      head.start,
      bytes.subarray(head.start).subarray(0, 9)
    );
    expect(at).toBe(head.start + 9);
    await i.drop();
    expect(await i.put(at, Buffer.from('more'))).toBe(at);
    expect(left()).toEqual([path.basename(made.file)]);
  });

  /** A disk that is nearly full: it takes some bytes, and says nothing. */
  function smallBites(most: number): void {
    const open = promises.open.bind(promises);
    vi.spyOn(promises, 'open').mockImplementation(async (...a) => {
      const f = await open(...a);
      const write = f.write.bind(f) as (...x: unknown[]) => unknown;
      Object.assign(f, {
        write: (b: Buffer, from = 0, n = b.length - from, at?: number | null) =>
          write(b, from, Math.min(n, most), at),
      });
      return f;
    });
  }

  it('a disk that takes a part of what it is given gets the rest as well', async () => {
    smallBites(1000);
    const again = await make(app);
    vi.restoreAllMocks();
    expect(await verdict(await wholeOf(again))).toBe('good');
    await removeTemp(again.file.replace(/\.pack$/, ''));

    smallBites(1000);
    const c = await takeIn(bytes);
    vi.restoreAllMocks();
    expect(readFileSync(c.work).equals(good)).toBe(true);
    await removeTemp(c.work.replace(/\.work$/, ''));
  });

  it('a part that was written halfway comes once more, in its own place', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    let bites = 0;
    const open = promises.open.bind(promises);
    vi.spyOn(promises, 'open').mockImplementation(async (...a) => {
      const f = await open(...a);
      const write = f.write.bind(f) as (...x: unknown[]) => unknown;
      Object.assign(f, {
        write: (b: Buffer, from: number, n: number, at: number) => {
          if (++bites === 2)
            throw Object.assign(new Error('x'), { code: 'EIO' });
          return write(b, from, Math.min(n, 700), at);
        },
      });
      return f;
    });
    const i = await Intake.open(shelf.dir, head);
    vi.restoreAllMocks();
    const rest = bytes.subarray(head.start);
    await expect(i.put(head.start, rest)).rejects.toThrow('x');
    expect(i.got).toBe(head.start);
    expect(await i.put(head.start, rest)).toBe(bytes.length);
    const c = await checkFile(i, { breathe, step: () => {} });
    expect(readFileSync(c.work).equals(good)).toBe(true);
    await removeTemp(i.base);
  });

  it('a disk that takes nothing more is full, not a file that is damaged', async () => {
    smallBites(0);
    await expect(takeIn(bytes)).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(make(app)).rejects.toMatchObject({ code: 'ENOSPC' });
    vi.restoreAllMocks();
    expect(left()).toEqual([path.basename(made.file)]);
  });

  it('a fault of the disk is not a fault of the file', async () => {
    const head = readHead(bytes.subarray(0, 8192), bytes.length, VERSION);
    const i = await Intake.open(shelf.dir, head);
    await i.put(head.start, bytes.subarray(head.start));
    await expect(
      checkFile(i, {
        breathe,
        step: pct => {
          if (pct > 20)
            throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        },
      })
    ).rejects.toMatchObject({ code: 'ENOSPC' });
    await i.drop();
    expect(left()).toEqual([path.basename(made.file)]);
  });
});

describe('in the numbers of now', () => {
  const ids = new Map([
    [OLD_BATTERY, 'new-1'],
    ['p1', 'new-2'],
  ]);
  it('every device in the rows and the notes, and nothing that only looks like it', async () => {
    const { work } = await takeIn(
      craft(db =>
        db.exec(
          `INSERT INTO context VALUES (${DEC4}, 'device:xp1', 'mode', 'a'), (${DEC4}, 'device:p1', 'mode', 'a'), (${DEC4 + 20 * DAY - 20 * DAY}, 'balance:day', 'p1', 'b');
           INSERT INTO meta VALUES ('plugsSeen', '{"p1":5,"p12":6,"x-p1":7}'), ('socketCheck', '{"plug/measure_power":{"battery":"${OLD_BATTERY}"}}');`
        )
      )
    );
    await prepare(work, {
      ids,
      checks: { 'new-3/measure_power': { battery: 'new-1' } },
      breathe,
    });
    const s = new SqliteStorage(sqlite, work, 'memory');
    const keys = s.listSignals().map(x => [x.deviceId, x.key.split('/')[0]]);
    expect(new Set(keys.map(k => k[0]))).toEqual(
      new Set(['new-1', 'new-2', 'plug', 'app'])
    );
    expect(keys.every(([a, b]) => a === b)).toBe(true);
    const texts = query(
      s.connection(),
      "SELECT DISTINCT source || '|' || key AS x FROM context"
    ).map(r => String(r.x));
    expect(texts).toContain('device:new-2|mode');
    expect(texts).toContain('device:xp1|mode');
    expect(texts).toContain('device:new-1|target_power_mode');
    expect(texts).toContain('balance:day|new-2');
    expect(texts).toContain('battery:eff|new-1');
    expect(texts.some(t => t.includes(OLD_BATTERY))).toBe(false);
    expect(s.getMeta('ownBatteries')).toBe('["new-1"]');
    expect(s.getMeta('plugsSeen')).toBe('{"new-2":5,"p12":6,"x-p1":7}');
    // [S] A plug that is another one now has to prove itself.
    expect(JSON.parse(s.getMeta('socketCheck')!)).toEqual({
      // It had not yet in the back-up: still.
      'plug/measure_power': { battery: 'new-1' },
      'new-3/measure_power': { battery: 'new-1' },
    });
    s.close();
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('rests over the rows that change, and leaves the others alone', async () => {
    const rests = async (to: Map<string, string>): Promise<number> => {
      const { work } = await takeIn(bytes);
      let n = 0;
      slow();
      await prepare(work, {
        ids: to,
        checks: {},
        breathe: async () => void (n += 1),
      });
      vi.restoreAllMocks();
      await removeTemp(work.replace(/\.work$/, ''));
      return n;
    };
    expect(await rests(new Map())).toBe(0);
    expect(await rests(ids)).toBeGreaterThan(0);
  });

  it('[S] without a note of what the battery is owed, whoever wrote it in', async () => {
    const { work } = await takeIn(
      craft(db =>
        db.exec(
          `INSERT INTO meta VALUES ('liveDue', 'homey/2400'), ('groupRestore', '{"a":1}'), ('restore', '{"wait":{}}')`
        )
      )
    );
    const proto = sqlite.DatabaseSync.prototype as { exec(q: string): void };
    const { exec } = proto;
    const said: string[] = [];
    vi.spyOn(proto, 'exec').mockImplementation(function (
      this: object,
      q: string
    ) {
      said.push(q);
      exec.call(this, q);
    });
    await prepare(work, { ids: new Map(), checks: {}, breathe });
    expect(said.join()).toContain('trusted_schema=OFF');
    const s = new SqliteStorage(sqlite, work, 'memory');
    for (const key of ['liveDue', 'groupRestore', 'restore']) {
      expect(s.getMeta(key) || null, key).toBeNull();
    }
    s.close();
    await removeTemp(work.replace(/\.work$/, ''));
  });

  it('every setting that names a device, also those of later parts', () => {
    const back: Kept = {
      roles: {
        current: { [`battery_meter:${OLD_BATTERY}`]: [{ deviceId: 'p1' }] },
      },
      peakNames: [
        { name: 'Kettle', w: 1900, minutes: 3, lost: 'p1', from: 5 },
        { name: '', w: 1950, minutes: 3, not: 'p1' },
        { name: 'Oven', w: 2000, minutes: 9, plug: 'p1', no: ['p1', 'other'] },
      ],
      pageLater: { 'plug:p1': 5, model: 6 },
      emsBatteries: { order: [OLD_BATTERY], byId: { [OLD_BATTERY]: {} } },
      emsAway: { keepOn: ['p1'] },
    };
    expect(translated(back, ids)).toEqual({
      roles: { current: { 'battery_meter:new-1': [{ deviceId: 'new-2' }] } },
      peakNames: [
        { name: 'Kettle', w: 1900, minutes: 3, lost: 'new-2', from: 5 },
        { name: '', w: 1950, minutes: 3, not: 'new-2' },
        {
          name: 'Oven',
          w: 2000,
          minutes: 9,
          plug: 'new-2',
          no: ['new-2', 'other'],
        },
      ],
      pageLater: { 'plug:new-2': 5, model: 6 },
      emsBatteries: { order: ['new-1'], byId: { 'new-1': {} } },
      emsAway: { keepOn: ['new-2'] },
    });
    expect(translated(back, new Map())).toEqual(back);
  });
});

it('a name for a file that nobody can guess', () => {
  expect(tempName('/x')).not.toBe(tempName('/x'));
  expect(path.basename(`${tempName('/x')}.work-wal`)).toMatch(TEMP_NAME);
  expect('ems-0123456789abcdef0123456789abcdef.sqlite').not.toMatch(TEMP_NAME);
});
