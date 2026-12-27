import {
  fileOf,
  noteOf,
  READY_MS,
  startWith,
  type Note,
} from '../../lib/backup/change';
import type { Disk, OpenDb } from '../../lib/backup/disk';
import type {
  CoreSide,
  Kept,
  Ready,
  SettingsStore,
  StartDid,
} from '../../lib/backup/inside';

/**
 * 0.7.2 [S]: a folder of Homey in memory and an app that is started again and
 * again: what the change at the start (`change.ts`) makes of it when it is
 * stopped at any step, when the power goes and Homey had stored all, none or
 * half of the settings, or when the disk is full. A name that was not brought
 * to the disk is lost with the power, and a file that was removed is back. In
 * memory, so that every step can be done in every way in a second;
 * `disk.test.ts` holds the real folder to the same.
 */

/** The app is stopped here: from now on it does nothing any more. */
export class Dead extends Error {}

export const NOW = Date.parse('2027-03-15T13:02:00Z');
export const MIN = 60_000;
export const HOUR = 60 * MIN;
const hex = (c: string): string => c.repeat(32);
/** The database of the days of now, and one of an earlier time. */
export const A = `ems-${hex('a')}`;
export const OLDER = `ems-${hex('0')}`;
export const WORK = `hbm-${hex('c')}.work`;

export const KEEP = [
  'emsTone',
  'weekStart',
  'roles',
  'emsAway',
  'recSelection',
  'emsGroup',
];
export const RUN = ['emsTonight', 'emsPlanned'];

/** What the user has in the clean days, and what is in the back-up. */
export const MINE: Kept = {
  emsTone: 'plain',
  roles: { grid: 'new-p1' },
  emsGroup: { shared: true, intervene: true },
  emsNoOther: true,
  emsPlanned: [
    { id: 'wash', startMs: NOW + 5 * HOUR, setAtMs: NOW, src: 'page' },
  ],
};
export const BACK: Kept = {
  emsTone: 'fun',
  weekStart: 'sun',
  roles: { grid: 'new-p1', pv: 'new-pv' },
};

const nowS = Math.floor(NOW / 1000);
const span = (from: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => from + i * 60);
/** The back-up of 28 days ago; the clean days; the last part of them. */
const OLD_ROWS = span(nowS - 28 * 86_400, 40);
const CLEAN_ROWS = span(nowS - 7_200, 60);
const LAST_ROWS = span(nowS - 3_600, 20);
export const ROWS = {
  old: OLD_ROWS.length,
  now: CLEAN_ROWS.length + LAST_ROWS.length,
};

export const ready = (more: Partial<Ready> = {}): Ready => ({
  work: WORK,
  choice: 'backup',
  back: BACK,
  intervene: false,
  live: true,
  own: [],
  ids: [],
  madeMs: NOW - 27 * 86_400_000,
  zone: 'Europe/Amsterdam',
  sinceS: nowS - 3_600,
  first: { joinS: CLEAN_ROWS[0]!, oldRows: OLD_ROWS.length, backTo: null },
  repaired: [],
  rawDays: 90,
  battery: null,
  span: { days: 28, from: '2027-02-15', to: '2027-02-16' },
  hole: null,
  sum: { days: 28, kwh: 12.5, eur: 3.21 },
  before: '2027-02-16',
  ...more,
});

/** A database, or a file that is none. */
export interface MemDb {
  meta: Map<string, string>;
  minutes: Set<number>;
  signals: number;
  /** What opening it gives (SQLite's number): 26 no database, 5 held. */
  wrong?: number;
}
const database = (
  minutes: readonly number[],
  meta: Record<string, string> = {}
): MemDb => ({
  meta: new Map(Object.entries({ schema_version: '1', ...meta })),
  minutes: new Set(minutes),
  signals: 1,
});
const sqliteError = (errcode: number): Error =>
  Object.assign(new Error(`SQLite ${errcode}`), {
    code: 'ERR_SQLITE_ERROR',
    errcode,
  });

export type Lost = 'all' | 'none' | 'half';

export class StartWorld {
  names = new Map<string, MemDb>();
  /** The names as they are on the disk for sure. */
  private sure = new Map<string, MemDb>();
  /** The settings as Homey has them in memory: key -> JSON. */
  live = new Map<string, string>();
  now = NOW;
  /** Every change on the disk or in the settings, in words. */
  steps: string[] = [];
  /** Stop before this step (1 = the first). */
  killAt: number | null = null;
  /** Is there no room on the disk at this step? */
  full: (n: number) => boolean = () => false;
  /** Bytes free, as Homey says. */
  freeBytes: number | null = null;
  /** What Homey says of a setting that is not there. */
  absent: null | undefined = undefined;
  /** Refuses a setting. */
  refuses: (key: string) => void = () => undefined;
  /** What the core does besides; and how often it was asked. */
  merge: (work: MemDb) => void = () => undefined;
  merges = 0;
  sum: Ready['sum'] = ready().sum;
  errors: string[] = [];
  removed: string[] = [];
  private dead = false;

  constructor(settings: Kept = MINE) {
    this.names.set(
      fileOf(A),
      database([...CLEAN_ROWS, ...LAST_ROWS], { liveDue: '' })
    );
    for (const [k, v] of Object.entries({
      ...settings,
      emsMode: 'shadow',
      dbName: A,
    })) {
      this.set(k, v);
    }
  }

  /** Everything stands ready: only the start is still to come. */
  stand(more: Partial<Ready> = {}, note: Partial<Note> = {}): this {
    // All of it but the last part, as the running app left it. With what may
    // never come out of a file: the change empties it itself.
    this.names.set(
      WORK,
      database([...OLD_ROWS, ...CLEAN_ROWS], {
        backup: '{"label":1}',
        liveDue: 'homey/-1500',
        groupRestore: '{"w":300,"sinceMs":1}',
      })
    );
    this.write(A, {
      ...noteOf(null),
      ...note,
      wait: {
        ...ready(more),
        k: 'take',
        step: 'ready',
        untilMs: NOW + READY_MS,
      },
    });
    return this;
  }

  older(note: Partial<Note> = {}): this {
    this.names.set(fileOf(OLDER), database(OLD_ROWS));
    this.write(OLDER, { ...noteOf(null), ...note });
    return this;
  }

  // ------------------------------------------------------------ the settings

  get(key: string): unknown {
    const v = this.live.get(key);
    return v === undefined ? null : JSON.parse(v);
  }
  set(key: string, value: unknown): void {
    this.live.set(key, JSON.stringify(value));
  }
  name(): string {
    return this.get('dbName') as string;
  }
  /** What the user chose, without what the change itself puts beside it. */
  mine(): Kept {
    return Object.fromEntries(
      [...KEEP, 'emsNoOther', ...RUN]
        .map(k => [k, this.get(k)] as const)
        .filter(([, v]) => v !== null)
    );
  }

  // ------------------------------------------------------------- the databases

  db(name = this.name()): MemDb {
    return this.names.get(fileOf(name))!;
  }
  meta(name: string, key: string): string | null {
    return this.db(name).meta.get(key) ?? null;
  }
  note(name = this.name()): Note {
    return noteOf(this.meta(name, 'restore'));
  }
  write(name: string, note: Note): void {
    this.db(name).meta.set('restore', JSON.stringify(note));
  }
  files(): string[] {
    return [...this.names.keys()].sort();
  }

  /** The power goes: a name that is not on the disk for sure is as before. */
  powerGone(): void {
    this.names = new Map(this.sure);
  }

  // ------------------------------------------------------------------ a start

  /** One change: here the app can be stopped, or the disk be full. */
  private step(what: string, writes: boolean): void {
    this.alive();
    this.steps.push(what);
    const n = this.steps.length;
    if (n === this.killAt) this.dead = true;
    this.alive();
    if (writes && this.full(n)) throw sqliteError(13);
  }
  private alive(): void {
    if (this.dead) throw new Dead('the app is stopped');
  }

  disk(): Disk {
    const kind = (file: string): string =>
      file.startsWith('hbm-') ? 'work' : file === fileOf(A) ? 'A' : 'other';
    const get = (file: string): MemDb => {
      this.alive();
      const db = this.names.get(file);
      if (db === undefined) throw sqliteError(14);
      if (db.wrong !== undefined) throw sqliteError(db.wrong);
      return db;
    };
    return {
      list: () => {
        this.alive();
        return [...this.names.keys(), 'app-stop.json', 'stranger.sqlite'];
      },
      has: file => {
        this.alive();
        return this.names.has(file);
      },
      size: file => (this.names.has(file) ? 6_000_000 : 0),
      free: () => this.freeBytes,
      open: (file, use, look = false) => {
        const db = get(file);
        const open: OpenDb = {
          get: key => {
            this.alive();
            return db.meta.get(key) ?? null;
          },
          set: (key, value) => {
            this.step(`${kind(file)}.${key}`, true);
            if (look) throw sqliteError(8);
            db.meta.set(key, value);
          },
          readContextFor: () => [],
          signals: () => db.signals,
        };
        return use(open);
      },
      rename: (from, to) => {
        this.step('rename', false);
        const db = get(from);
        this.names.delete(from);
        this.names.set(to, db);
      },
      flush: file => {
        this.step('flush', false);
        get(file);
      },
      flushNames: () => {
        this.step('flush names', false);
        this.sure = new Map(this.names);
      },
      remove: file => {
        this.step(`remove ${kind(file)}`, false);
        this.removed.push(file);
        this.names.delete(file);
      },
    };
  }

  private settings(): SettingsStore {
    return {
      get: key => {
        this.alive();
        return this.live.has(key) ? this.get(key) : this.absent;
      },
      set: (key, value) => {
        this.step(`set ${key}`, false);
        this.refuses(key);
        this.set(key, value);
      },
      unset: key => {
        this.step(`unset ${key}`, false);
        this.refuses(key);
        this.live.delete(key);
      },
    };
  }

  core(): CoreSide {
    const fileIn = (at: string): MemDb =>
      this.names.get(at.slice('/userdata/'.length))!;
    return {
      KEEP,
      RUN,
      daysLeft: () => 0,
      sumOf: () => this.sum,
      merge: async (work, now, o) => {
        this.step('merge', false);
        this.merges++;
        this.merge(fileIn(work));
        // The last part of the days of now, as often as asked.
        for (const ts of fileIn(now).minutes) {
          if (ts >= o.sinceS) fileIn(work).minutes.add(ts);
        }
        return { did: 'merged', first: o.first!, firstDay: null, hole: null };
      },
      settingsAfter: i =>
        i.choice === 'now'
          ? {
              set: { liveByPage: true },
              unset: [],
              unrecorded: [],
              planned: null,
            }
          : {
              set: { ...i.back, emsMode: 'shadow', liveByPage: true },
              unset: [
                ...KEEP.filter(k => i.back[k] === undefined),
                'emsNoOther',
                ...RUN,
              ],
              unrecorded: [],
              planned: {
                ids: ((i.now.emsPlanned ?? []) as Array<{ id: string }>).map(
                  p => p.id
                ),
                night: false,
                away: false,
              },
            },
    };
  }

  /**
   * The app starts. Null: it was stopped before this was over. `lost`: 'all' it
   * is only the app that stopped; else the power went, and Homey had stored
   * none or half of the settings of this start.
   */
  async start(lost: Lost = 'all'): Promise<StartDid | null> {
    const before = new Map(this.live);
    this.sure = new Map(this.names);
    this.dead = false;
    this.steps = [];
    const did = await startWith(
      {
        settings: this.settings(),
        dir: '/userdata',
        now: () => this.now,
        core: this.core(),
        log: () => undefined,
        error: (...a) => void this.errors.push(a.map(String).join(' ')),
      },
      this.disk()
    );
    if (!this.dead) return did;
    this.killAt = null;
    if (lost === 'all') return null;
    this.powerGone();
    const mix = new Map(before);
    let n = this.steps.length; // another half every time
    for (const k of new Set([...before.keys(), ...this.live.keys()])) {
      if (lost === 'none' || ++n % 2 === 0) continue;
      const v = this.live.get(k);
      if (v === undefined) mix.delete(k);
      else mix.set(k, v);
    }
    this.live = mix;
    return null;
  }
}
