import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Transform } from 'node:stream';
import zlib from 'node:zlib';
import {
  shapeOf,
  SQLITE_SCHEMA_VERSION,
  SqliteStorage,
  TABLES,
  type SqliteDatabase,
} from '../db/sqlite-storage';
import {
  DAY_S,
  HOUR_S,
  localDate,
  nextLocalDayStart,
  QUARTER_S,
} from '../db/time';
import { META } from '../recorder/summarizer';
import { describeError } from '../logger';
import type { FileInside, FileLabel, Kept, OwnDevice } from './inside';
import { IN_FILE, INSIDE_NOTE, KEEP, sumOf } from './lists';
import { FIRST_S, sqliteModule } from './merge';
import { SETS } from './own';
import { inParts, Pace, PART_BYTES } from './pace';
import type { BackupFault, BackupSpan } from './types';

/**
 * 0.7.2: the one file of a back-up. The first line says what it is, the second
 * line is a label that can be read by eye (`FileLabel`), and after it comes the
 * whole database, packed. What is no row (the settings, the devices of the
 * app) is in that database as one note.
 *
 * Making it changes nothing of the app: SQLite copies the open database while
 * the app goes on writing. A file that comes back is not trusted: the label is
 * looked at first, then the sum over all of it, then every table, every row and
 * every time in it. Nothing in it is ever run.
 */

const MAGIC = 'HBM-BACK-UP 1\n';
/** The first two lines, at most (bytes). */
export const HEAD_BYTES = 8192;
/** The settings and the devices in it, at most (bytes); all notes, and a row. */
const INSIDE_BYTES = 1_000_000;
const NOTES_BYTES = 8_000_000;
const TEXT_BYTES = 4_000_000;
/** A signal has a number; the app gives them out one by one. */
const MOST_NUMBER = 1_000_000;
/** So many there can be, and so long their names (characters). */
const MOST_SIGNALS = 20_000;
const NAMES_LENGTH = 10_000;
/** Pages of the database per step of the copy. */
const COPY_RATE = 400;
/** A clock may be a little off (ms). */
const CLOCK_MS = 2 * 60_000;

/** The job stops; the page says why. `why` is for the log. */
export class BackupError extends Error {
  constructor(
    readonly fault: BackupFault,
    readonly why = ''
  ) {
    super(why === '' ? fault.code : `${fault.code}: ${why}`);
  }
}
const damaged = (why: string): BackupError =>
  new BackupError({ code: 'damaged' }, why);

type Row = Record<string, unknown>;
const isObj = (x: unknown): x is Row =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const isCount = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0;

// ------------------------------------------------------- the temporary files

/** Only files with such a name ever go away by themselves. */
export const TEMP_NAME =
  /^hbm-[0-9a-f]{32}\.(part|work|pack)(-wal|-shm|-journal)?$/;

/** A name nobody can guess: /userdata can be read by who knows the name. */
export const tempName = (dir: string): string =>
  path.join(dir, `hbm-${randomBytes(16).toString('hex')}`);

export async function removeTemp(base: string): Promise<void> {
  for (const kind of ['part', 'work', 'pack']) {
    for (const more of ['', '-wal', '-shm', '-journal']) {
      await fs.rm(`${base}.${kind}${more}`, { force: true }).catch(() => {});
    }
  }
}

/** On the disk for sure, not only on its way. */
export async function toDisk(file: string): Promise<void> {
  const f = await fs.open(file, 'r+');
  try {
    await f.sync();
  } finally {
    await f.close();
  }
}

/**
 * All of it, at this place in the file. A disk that is nearly full takes a part
 * of what it is given and says nothing: the back-up then missed a piece in the
 * middle, or its end.
 */
async function writeAll(
  file: Awaited<ReturnType<typeof fs.open>>,
  part: Uint8Array,
  at: number
): Promise<void> {
  for (let done = 0; done < part.length;) {
    const { bytesWritten } = await file.write(
      part,
      done,
      part.length - done,
      at + done
    );
    if (bytesWritten === 0) {
      throw Object.assign(new Error('the disk takes nothing more'), {
        code: 'ENOSPC',
      });
    }
    done += bytesWritten;
  }
}

/**
 * A file through zlib into another one, a small part at a time and with one
 * buffer: a pipeline of streams leaves a hundred MB behind for the collector.
 */
async function through(
  from: string,
  zip: Transform,
  to: string,
  pace: Pace,
  seen: (part: Buffer) => void,
  read: (bytes: number) => void = () => {}
): Promise<void> {
  const input = await fs.open(from, 'r');
  const output = await fs.open(to, 'w');
  const buffer = Buffer.allocUnsafe(PART_BYTES);
  const feed = async (): Promise<void> => {
    let all = 0;
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length);
      if (bytesRead === 0) break;
      all += bytesRead;
      await new Promise<void>(resolve => {
        zip.write(buffer.subarray(0, bytesRead), () => resolve());
      });
      read(all);
    }
    zip.end();
  };
  // Never waited for: when it stops halfway zlib often says nothing any more of
  // what it was handed.
  void feed().catch((error: Error) => zip.destroy(error));
  let at = 0;
  try {
    for await (const part of zip) {
      seen(part as Buffer);
      await writeAll(output, part as Buffer, at);
      at += (part as Buffer).length;
      await pace.step();
    }
  } finally {
    await input.close();
    await output.close();
  }
}

// ------------------------------------------------------------- the first bytes

/** What a file that was chosen says it is. */
export interface Head {
  label: FileLabel;
  /** Where the packed part begins. */
  start: number;
  /** Made by a later version of the app. */
  later: boolean;
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HASH = /^[0-9a-f]{64}$/;

const isLater = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  const i = x!.findIndex((n, k) => n !== y![k]);
  return i >= 0 && x![i]! > y![i]!;
};

function labelOf(x: Row): FileLabel | null {
  const { span, sum, rows } = x;
  const ok =
    x.app === 'nl.syscheck.ems' &&
    x.form === 1 &&
    typeof x.v === 'string' &&
    VERSION.test(x.v) &&
    isCount(x.schema) &&
    isCount(x.madeMs) &&
    typeof x.zone === 'string' &&
    x.zone.length <= 64 &&
    (x.homey === null || (typeof x.homey === 'string' && HASH.test(x.homey))) &&
    isObj(span) &&
    isCount(span.days) &&
    [span.from, span.to].every(d => typeof d === 'string' && DATE.test(d)) &&
    isObj(sum) &&
    isCount(sum.days) &&
    typeof sum.kwh === 'number' &&
    (sum.eur === null || typeof sum.eur === 'number') &&
    isObj(rows) &&
    TABLES.every(t => isCount(rows[t])) &&
    isCount(x.full) &&
    isCount(x.bytes) &&
    typeof x.sha256 === 'string' &&
    HASH.test(x.sha256);
  return ok ? (x as unknown as FileLabel) : null;
}

/** Throws what is wrong with it, as far as the first bytes tell. */
export function readHead(first: Buffer, size: number, version: string): Head {
  const text = first.toString('latin1');
  if (!text.startsWith('HBM-BACK-UP ')) {
    // The CSV export of one table begins with the names of its columns, also
    // after a visit to a spreadsheet.
    const table = /^(\u00ef\u00bb\u00bf)?"?(time|id)"?[,;\t]/;
    throw new BackupError({ code: table.test(text) ? 'export' : 'not_ours' });
  }
  if (!text.startsWith(MAGIC))
    throw new BackupError({ code: 'newer', v: null });
  const end = first.indexOf(10, MAGIC.length);
  if (end < 0 || end >= HEAD_BYTES) throw damaged('no label');
  let label: FileLabel | null = null;
  try {
    const text = first.subarray(MAGIC.length, end).toString();
    label = labelOf(JSON.parse(text) as Row);
  } catch {
    // no label either
  }
  if (label === null) throw damaged('label');
  if (label.schema > SQLITE_SCHEMA_VERSION) {
    throw new BackupError({ code: 'newer', v: label.v });
  }
  const start = end + 1;
  const missing = start + label.bytes - size;
  if (missing > 0) {
    throw new BackupError({
      code: 'half',
      missingMb: Math.ceil(missing / 1e6),
    });
  }
  if (missing < 0) throw damaged('longer than it says');
  return { label, start, later: isLater(label.v, version) };
}

/** Which Homey it was made on: its cloud id as a code, never the id itself. */
export const homeyCode = (id: string | null): string | null =>
  id === null || id === ''
    ? null
    : createHash('sha256').update(`hbm${id}`).digest('hex');

/** Throws when this Homey is known not to be the one it was made on. */
export function checkHere(
  label: FileLabel,
  here: { homey: string | null; zone: string; nowMs: number }
): void {
  const { homey } = here;
  if (label.homey !== null && homey !== null && label.homey !== homey) {
    throw new BackupError({ code: 'other_homey' });
  }
  if (label.zone !== here.zone) {
    throw new BackupError({ code: 'other_zone', zone: label.zone });
  }
  if (label.madeMs > here.nowMs + CLOCK_MS) {
    throw new BackupError({ code: 'future' });
  }
}

// ------------------------------------------------------- what is in a database

const TIMED = TABLES.filter(t => t !== 'signal');
/** A value of every row: it is really read, and a damaged page is seen. */
const READS: Record<string, string> = {
  minute: 'ok',
  raw: 'value',
  quarter: 'mean',
  hour: 'mean',
  day: 'mean',
  context: 'length(value)',
  event: 'length(text)',
  insights: 'value',
};

interface Looked {
  rows: Record<string, number>;
  /** The first and the last time of all rows (epoch s). */
  from: number | null;
  to: number | null;
  /** The longest text (characters). */
  longest: number;
}

async function lookThrough(
  db: SqliteDatabase,
  pace: Pace,
  step: (part: number) => void = () => {}
): Promise<Looked> {
  const count = db.prepare('SELECT count(*) AS n FROM signal').get() as Row;
  const out: Looked = {
    rows: { signal: Number(count.n) },
    from: null,
    to: null,
    longest: 0,
  };
  for (const [i, table] of TIMED.entries()) {
    // Two questions: asked together SQLite reads the whole table.
    const ends = db
      .prepare(
        `SELECT (SELECT min(ts) FROM ${table}) AS a, (SELECT max(ts) FROM ${table}) AS b`
      )
      .get() as Row;
    out.rows[table] = 0;
    if (ends.a !== null) {
      const from = Number(ends.a);
      const to = Number(ends.b);
      if (!Number.isInteger(from) || !Number.isInteger(to)) {
        throw damaged('times');
      }
      out.from = Math.min(out.from ?? from, from);
      out.to = Math.max(out.to ?? to, to);
      // Times that cannot be are not walked along: a day of 1970 is far away.
      const read = db.prepare(
        `SELECT count(*) AS n, total(${READS[table]}) AS s, max(${READS[table]}) AS m FROM ${table} WHERE ts >= ? AND ts < ?`
      );
      const add = (a: number, b: number): void => {
        const row = read.get(a, b) as Row;
        out.rows[table]! += Number(row.n);
        if (table === 'context' || table === 'event') {
          out.longest = Math.max(out.longest, Number(row.m ?? 0));
        }
      };
      add(from, Math.min(FIRST_S, to + 1));
      await inParts(
        pace,
        {
          from: Math.max(from, FIRST_S),
          to: to + 1,
          first: DAY_S / 4,
          least: QUARTER_S,
          most: 60 * DAY_S,
        },
        add
      );
    }
    step((i + 1) / TIMED.length);
  }
  await lookBeside(db, pace, out.rows.context!);
  return out;
}

/** An index that only makes reading faster: a full disk leaves it out. */
const SPARE = 'context_key';

/** Every kind of text there is, with the time after its last one. */
function* textsIn(
  db: SqliteDatabase
): Generator<{ key: string; source: string; from: number; to: number }> {
  const next = db.prepare(
    'SELECT key, source FROM context WHERE (key, source) > (?, ?) ORDER BY key, source LIMIT 1'
  );
  const ends = db.prepare(
    'SELECT min(ts) AS a, max(ts) AS b FROM context WHERE key = ? AND source = ?'
  );
  let at: Row | undefined = { key: '', source: '' };
  for (;;) {
    at = next.get(at.key, at.source) as Row | undefined;
    if (at === undefined) return;
    const [key, source] = [String(at.key), String(at.source)];
    const { a, b } = ends.get(key, source) as Row;
    yield { key, source, from: Number(a), to: Number(b) + 1 };
  }
}

/**
 * What no table is read through and every write needs: the list of free pages,
 * and the spare index. With a damaged page in one of them the file was called
 * good, while it could never be put back.
 */
async function lookBeside(
  db: SqliteDatabase,
  pace: Pace,
  texts: number
): Promise<void> {
  // Of the whole database only the list of tables and the free pages.
  const [says] = db
    .prepare('PRAGMA integrity_check(sqlite_schema)')
    .all() as Row[];
  if (says?.integrity_check !== 'ok') throw damaged('free pages');
  const spare = 'SELECT 1 FROM sqlite_schema WHERE name = ?';
  if (db.prepare(spare).get(SPARE) === undefined) return;
  const count = db.prepare(
    `SELECT count(*) AS n FROM context INDEXED BY ${SPARE} WHERE key = ? AND source = ? AND ts >= ? AND ts < ?`
  );
  let found = 0;
  for (const { key, source, from, to } of textsIn(db)) {
    await inParts(
      pace,
      { from, to, first: 2 * DAY_S, least: HOUR_S, most: 60 * DAY_S },
      (a, b) => {
        found += Number((count.get(key, source, a, b) as Row).n);
      }
    );
  }
  if (found !== texts) throw damaged('an index');
}

/**
 * The days on which something was measured, the one that still goes on too, and
 * the first and the last of them. Null: nothing was measured yet.
 */
export function spanOf(
  db: SqliteDatabase,
  zone: string,
  nowS: number
): BackupSpan | null {
  const one = (sql: string, ...values: number[]): number | null => {
    const x = (db.prepare(sql).get(...values) as Row | undefined)?.x;
    return x === null || x === undefined ? null : Number(x);
  };
  const days = new Set(
    (
      db
        .prepare('SELECT DISTINCT ts FROM day WHERE ts >= ? AND ts <= ?')
        .all(FIRST_S, nowS) as Row[]
    ).map(r => localDate(Number(r.ts), zone))
  );
  // After the last day that is summarised: a quarter or a minute is enough.
  const next = db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .get(META.dayNext) as Row | undefined;
  let from = Math.max(FIRST_S, Number(next?.value ?? 0) || 0);
  for (;;) {
    const found = ['quarter', 'minute']
      .map(table =>
        one(
          `SELECT min(ts) AS x FROM ${table} WHERE ts >= ? AND ts <= ?`,
          from,
          nowS
        )
      )
      .filter(x => x !== null);
    if (found.length === 0) break;
    const at = Math.min(...found);
    days.add(localDate(at, zone));
    from = nextLocalDayStart(at, zone);
  }
  const all = [...days].sort();
  return all.length === 0
    ? null
    : { days: all.length, from: all[0]!, to: all.at(-1)! };
}

/** Out of the file: what goes on now, and what belongs to this installation. */
function cleanNotes(db: SqliteDatabase): void {
  const drop = db.prepare('DELETE FROM meta WHERE key = ?');
  const put = db.prepare('UPDATE meta SET value = ? WHERE key = ?');
  for (const { key, value } of db
    .prepare('SELECT key, value FROM meta')
    .all() as Array<{ key: string; value: string }>) {
    if (!IN_FILE.has(key)) {
      drop.run(key);
      continue;
    }
    if (key !== 'sunHold' && key !== 'peakShave') continue;
    // [S] The days, not what it was doing. Empty, not absent: without `st` the
    // app throws the days away as well.
    try {
      const { b: _, ...kept } = JSON.parse(value) as Row;
      put.run(JSON.stringify({ ...kept, st: {} }), key);
    } catch {
      drop.run(key);
    }
  }
}

/** The settings that come along. [S] The group without intervening. */
function keptSettings(get: (key: string) => unknown): Kept {
  const out: Kept = {};
  for (const key of KEEP) {
    const value = get(key);
    if (value === null || value === undefined) continue;
    out[key] =
      key === 'emsGroup' && isObj(value)
        ? { ...value, intervene: false }
        : value;
  }
  return out;
}

// ------------------------------------------------------------------- making it

export interface MakeIn {
  /** The database of the app, open and in use. */
  storage: SqliteStorage;
  settings: (key: string) => unknown;
  own: OwnDevice[];
  dir: string;
  version: string;
  zone: string;
  homey: string | null;
  now: () => number;
  breathe: () => Promise<void>;
  step: (step: 'copy' | 'pack', pct: number | null) => void;
}
export interface Made {
  /** The packed part, on the disk; `head` goes before it. */
  file: string;
  head: Buffer;
  label: FileLabel;
  size: number;
}

/** Cleaned and counted, with all that is no row in it. */
async function settle(file: string, m: MakeIn, pace: Pace): Promise<FileLabel> {
  const madeMs = m.now();
  const madeS = Math.floor(madeMs / 1000);
  // The app's own storage: an older database gets the tables it still lacks.
  const storage = new SqliteStorage(sqliteModule(), file, 'memory');
  try {
    const db = storage.connection();
    db.exec('PRAGMA secure_delete=ON');
    cleanNotes(db);
    await pace.step();
    // Rows of a clock that was wrong (at a start of Homey, or after a power
    // cut) say nothing, and would make the file look damaged.
    for (const table of TIMED) {
      const drop = (where: string, s: number): void =>
        void db.prepare(`DELETE FROM ${table} WHERE ts ${where} ?`).run(s);
      drop('<', FIRST_S);
      drop('>', madeS);
      await pace.step();
    }
    const { rows } = await lookThrough(db, pace);
    const today = localDate(madeS, m.zone);
    const label: FileLabel = {
      app: 'nl.syscheck.ems',
      v: m.version,
      form: 1,
      schema: SQLITE_SCHEMA_VERSION,
      madeMs,
      zone: m.zone,
      homey: m.homey,
      span: spanOf(db, m.zone, madeS) ?? { days: 0, from: today, to: today },
      sum: sumOf(storage, today),
      rows,
      // Known when it is packed.
      full: 0,
      bytes: 0,
      sha256: '0'.repeat(64),
    };
    const group = m.settings('emsGroup');
    const inside: FileInside = {
      label,
      settings: keptSettings(m.settings),
      own: m.own,
      intervene: isObj(group) && group.intervene === true,
      live: m.settings('emsMode') === 'live',
    };
    storage.setMeta(INSIDE_NOTE, JSON.stringify(inside));
    return label;
  } finally {
    storage.close();
  }
}

export async function makeBackup(m: MakeIn): Promise<Made> {
  const base = tempName(m.dir);
  const work = `${base}.work`;
  const file = `${base}.pack`;
  const pace = new Pace(m.breathe);
  try {
    m.step('copy', null);
    await sqliteModule().backup!(m.storage.connection(), work, {
      rate: COPY_RATE,
    });
    await m.breathe();
    const label = await settle(work, m, pace);
    label.full = (await fs.stat(work)).size;
    m.step('pack', 0);
    const hash = createHash('sha256');
    await through(
      work,
      zlib.createGzip({ level: 2, chunkSize: PART_BYTES }),
      file,
      pace,
      part => {
        hash.update(part);
        label.bytes += part.length;
      },
      all => m.step('pack', Math.floor((100 * all) / label.full))
    );
    label.sha256 = hash.digest('hex');
    const head = Buffer.from(`${MAGIC}${JSON.stringify(label)}\n`);
    await fs.rm(work, { force: true });
    return { file, head, label, size: head.length + label.bytes };
  } catch (error) {
    await removeTemp(base);
    throw error;
  }
}

/** The name it gets when it is saved. */
export const fileName = (label: FileLabel): string =>
  `HBM-back-up-${localDate(Math.floor(label.madeMs / 1000), label.zone)}.hbm`;

/** One part of it, by its place in the whole file. */
export async function partOf(
  made: Made,
  at: number,
  most: number
): Promise<Buffer> {
  const end = Math.min(made.size, at + most);
  const { head } = made;
  if (at < 0) return Buffer.alloc(0);
  const from = Math.max(0, at - head.length);
  const rest = Buffer.alloc(Math.max(0, end - head.length - from));
  const f = await fs.open(made.file, 'r');
  try {
    const { bytesRead } = await f.read(rest, 0, rest.length, from);
    if (bytesRead !== rest.length) throw new Error('the file is shorter');
  } finally {
    await f.close();
  }
  return Buffer.concat([head.subarray(at, Math.min(end, head.length)), rest]);
}

// ----------------------------------------------------------------- it comes in

/**
 * A file that comes in, part after part. The answer is always how far it is, by
 * the place in the whole file; the page goes on from there. A part twice, or
 * one too far ahead, changes nothing.
 */
export class Intake {
  got: number;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private file: Awaited<ReturnType<typeof fs.open>> | null,
    readonly base: string,
    readonly head: Head
  ) {
    this.got = head.start;
  }

  static async open(dir: string, head: Head): Promise<Intake> {
    const base = tempName(dir);
    return new Intake(await fs.open(`${base}.part`, 'w'), base, head);
  }

  get size(): number {
    return this.head.start + this.head.label.bytes;
  }

  put(at: number, part: Buffer): Promise<number> {
    const done = this.queue.then(async () => {
      if (
        this.file !== null &&
        at === this.got &&
        part.length > 0 &&
        at + part.length <= this.size
      ) {
        await writeAll(this.file, part, at - this.head.start);
        this.got += part.length;
      }
      return this.got;
    });
    this.queue = done.catch(() => {});
    return done;
  }

  /** From here on nothing is written; what was being written is. */
  async close(): Promise<void> {
    const { file } = this;
    this.file = null;
    await file?.close();
  }

  async drop(): Promise<void> {
    await this.close().catch(() => {});
    await removeTemp(this.base);
  }
}

// ----------------------------------------------------------------- is it good?

/** The tables and indexes this version of the app makes, to the letter. */
function ourShape(): string[] {
  const storage = new SqliteStorage(sqliteModule(), null);
  const shape = shapeOf(storage.connection());
  storage.close();
  return shape;
}
const isSpare = (line: string): boolean => line.startsWith(`index|${SPARE}|`);

const KINDS = new Set(['battery', 'pv', 'p1meter', 'plug']);
const isWatt = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100_000;

type OwnKind = OwnDevice['kind'];

/** Only those that such a device has, and only short ones. */
const setsOf = (kind: OwnKind, sets: Row): Record<string, string> =>
  Object.fromEntries(
    Object.keys(SETS[kind] ?? {})
      .map((k): [string, unknown] => [k, sets[k]])
      .filter(
        (x): x is [string, string] =>
          typeof x[1] === 'string' && x[1].length <= 20
      )
  );

function ownOf(x: unknown): OwnDevice[] {
  const out: OwnDevice[] = [];
  for (const d of (Array.isArray(x) ? x : []) as unknown[]) {
    if (!isObj(d) || typeof d.id !== 'string' || out.length >= 100) continue;
    const { id, kind, name, codes, powers: p } = d;
    if (!/^[0-9A-Za-z-]{1,64}$/.test(id) || !KINDS.has(String(kind))) continue;
    out.push({
      id,
      kind: kind as OwnDevice['kind'],
      name: String(name ?? '').slice(0, 100),
      codes: (Array.isArray(codes) ? (codes as unknown[]) : [])
        .filter((c): c is string => typeof c === 'string')
        .slice(0, 10),
      ...(isObj(p) && isWatt(p.chargeW) && isWatt(p.dischargeW)
        ? { powers: { chargeW: p.chargeW, dischargeW: p.dischargeW } }
        : {}),
      ...(isObj(d.sets) ? { sets: setsOf(kind as OwnKind, d.sets) } : {}),
    });
  }
  return out;
}

/** What is no row; the label in it has to say the same as the one outside. */
function insideOf(db: SqliteDatabase, label: FileLabel): FileInside {
  const notes = db
    .prepare(
      `SELECT total(length(value)) AS all_, (SELECT length(CAST(value AS BLOB)) FROM meta WHERE key = '${INSIDE_NOTE}') AS own, (SELECT value FROM meta WHERE key = 'schema_version') AS version FROM meta`
    )
    .get() as Row;
  if (notes.own === null) throw damaged('no settings in it');
  if (Number(notes.own) > INSIDE_BYTES || Number(notes.all_) > NOTES_BYTES) {
    throw damaged('too much in the notes');
  }
  if (Number(notes.version) !== label.schema) throw damaged('schema');
  let x: unknown = null;
  try {
    const row = db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(INSIDE_NOTE) as Row;
    x = JSON.parse(String(row.value));
  } catch {
    // no settings either
  }
  if (!isObj(x) || !isObj(x.settings) || !isObj(x.label)) {
    throw damaged('settings');
  }
  const told = (l: Row): string => {
    const { full: _f, bytes: _b, sha256: _s, ...rest } = l;
    return JSON.stringify(rest);
  };
  if (told(x.label) !== told(label as unknown as Row)) {
    throw damaged('another label inside');
  }
  const { settings } = x;
  return {
    label,
    // Only what is a choice of the user, whatever else is in it.
    settings: keptSettings(key => settings[key]),
    own: ownOf(x.own),
    intervene: x.intervene === true,
    live: x.live === true,
  };
}

export interface Checked {
  /** The database, unpacked: the work file. */
  work: string;
  inside: FileInside;
  /** Every device something was measured of. */
  devices: Set<string>;
}

/**
 * Is it the file that was made, whole, and only what the app makes itself?
 * Throws `damaged` when it is not. Leaves the unpacked database behind, and the
 * file that came in not.
 */
export async function checkFile(
  i: Intake,
  o: { breathe: () => Promise<void>; step: (pct: number) => void }
): Promise<Checked> {
  await i.close();
  const { label } = i.head;
  const part = `${i.base}.part`;
  const work = `${i.base}.work`;
  const pace = new Pace(o.breathe);

  const hash = createHash('sha256');
  const f = await fs.open(part, 'r');
  try {
    const buffer = Buffer.allocUnsafe(4 * PART_BYTES);
    for (let all = 0; ;) {
      const { bytesRead } = await f.read(buffer, 0, buffer.length);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      all += bytesRead;
      o.step(Math.floor((10 * all) / label.bytes));
      await pace.step();
    }
  } finally {
    await f.close();
  }
  if (hash.digest('hex') !== label.sha256) throw damaged('sum');

  let full = 0;
  try {
    await through(
      part,
      zlib.createGunzip({ chunkSize: PART_BYTES }),
      work,
      pace,
      chunk => {
        full += chunk.length;
        if (full > label.full) throw damaged('unpacks to more than it says');
        o.step(10 + Math.floor((40 * full) / label.full));
      }
    );
  } catch (error) {
    const { code } = error as { code?: unknown };
    // Not of the file: no room, or a breath that stopped the job.
    if (typeof code !== 'string' || !code.startsWith('Z_')) throw error;
    throw damaged(describeError(error));
  }
  if (full !== label.full) throw damaged('unpacks to less than it says');
  await fs.rm(part, { force: true });

  // What SQLite itself says of a file from elsewhere is about that file.
  const about = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      throw error instanceof BackupError
        ? error
        : damaged(describeError(error));
    }
  };
  const db = about(() => new (sqliteModule().DatabaseSync)(work));
  try {
    const have = about(() => {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON');
      return shapeOf(db);
    });
    const ours = ourShape();
    const strange = have.filter(line => !ours.includes(line));
    const absent = ours.filter(l => !have.includes(l) && !isSpare(l));
    if (strange.length > 0 || absent.length > 0) {
      // Nothing is wrong with one of a later version that keeps more.
      throw i.head.later
        ? new BackupError({ code: 'newer', v: label.v }, 'tables')
        : damaged('tables');
    }
    // Before anything is read that costs time: how much is it?
    const inside = about(() => insideOf(db, label));
    let looked: Looked;
    try {
      looked = await lookThrough(db, pace, done =>
        o.step(50 + Math.floor(50 * done))
      );
    } catch (error) {
      const { code } = error as { code?: unknown };
      if (code !== 'ERR_SQLITE_ERROR') throw error;
      throw damaged(describeError(error));
    }
    if (TABLES.some(t => looked.rows[t] !== label.rows[t])) {
      throw damaged('rows');
    }
    if (
      (looked.from ?? FIRST_S) < FIRST_S ||
      (looked.to ?? 0) > label.madeMs / 1000
    ) {
      throw damaged('times');
    }
    if (looked.longest > TEXT_BYTES) throw damaged('a text is too long');
    const ids = about(
      () =>
        db
          .prepare(
            `SELECT min(id) AS a, max(id) AS b, max(length(key || device_id || capability || device_name || title || ifnull(units, ''))) AS names, (SELECT value FROM meta WHERE key = 'signal_id_top') AS top FROM signal`
          )
          .get() as Row
    );
    // The app has them all in its memory.
    if (
      looked.rows.signal! > MOST_SIGNALS ||
      Number(ids.names) > NAMES_LENGTH ||
      Number(ids.a ?? 1) < 1 ||
      Math.max(Number(ids.b ?? 0), Number(ids.top) || 0) > MOST_NUMBER
    ) {
      throw damaged('numbers');
    }
    const devices = new Set(
      (
        db.prepare('SELECT DISTINCT device_id AS id FROM signal').all() as Row[]
      ).map(r => String(r.id))
    );
    devices.delete('app');
    return { work, inside, devices };
  } finally {
    db.close();
  }
}

// --------------------------------------------------------- before it is merged

/** Another number for every device in a text, whatever it is part of. */
export function translator(
  ids: ReadonlyMap<string, string>
): (text: string) => string {
  if (ids.size === 0) return text => text;
  const all = [...ids.keys()].map(id => id.replace(/[^0-9A-Za-z_-]/g, '\\$&'));
  const one = new RegExp(
    `(?<![0-9A-Za-z_-])(${all.join('|')})(?![0-9A-Za-z_-])`,
    'g'
  );
  return text => text.replace(one, id => ids.get(id)!);
}

/**
 * The work file in the numbers of now, for the devices that were paired again
 * (`ids`: old -> new). `checks` [S]: plugs at a battery that have to prove
 * themselves (`socket-check.ts`).
 */
export async function prepare(
  work: string,
  o: {
    ids: ReadonlyMap<string, string>;
    checks: Readonly<Record<string, { battery: string }>>;
    breathe: () => Promise<void>;
  }
): Promise<void> {
  const pace = new Pace(o.breathe);
  const tr = translator(o.ids);
  const storage = new SqliteStorage(sqliteModule(), work, 'memory');
  try {
    const db = storage.connection();
    db.exec('PRAGMA trusted_schema=OFF');
    cleanNotes(db);
    const move = db.prepare(
      'UPDATE OR IGNORE signal SET key = ?, device_id = ? WHERE id = ?'
    );
    for (const s of db
      .prepare('SELECT id, key, device_id FROM signal')
      .all() as Row[]) {
      const to = o.ids.get(String(s.device_id));
      if (to === undefined) continue;
      const rest = String(s.key).slice(String(s.device_id).length);
      move.run(to + rest, to, s.id);
    }
    const change = db.prepare(
      'UPDATE context SET source = ?, key = ? WHERE key = ? AND source = ? AND ts >= ? AND ts < ?'
    );
    // All of them first: they get other names on the way.
    for (const { key, source, from, to } of [...textsIn(db)]) {
      const now = [tr(source), tr(key)];
      if (now[0] === source && now[1] === key) continue;
      await inParts(
        pace,
        { from, to, first: 2 * DAY_S, least: HOUR_S, most: 60 * DAY_S },
        (a, b) => void change.run(...now, key, source, a, b)
      );
    }
    for (const { key, value } of db
      .prepare('SELECT key, value FROM meta')
      .all() as Array<{ key: string; value: string }>) {
      storage.setMeta(key, tr(value));
    }
    let was: Row = {};
    try {
      was = JSON.parse(String(storage.getMeta('socketCheck'))) as Row;
    } catch {
      // damaged: only the new ones
    }
    storage.setMeta('socketCheck', JSON.stringify({ ...was, ...o.checks }));
  } finally {
    storage.close();
  }
}

/** The settings of the file, in the numbers of now. */
export const translated = (
  settings: Kept,
  ids: ReadonlyMap<string, string>
): Kept => JSON.parse(translator(ids)(JSON.stringify(settings))) as Kept;
