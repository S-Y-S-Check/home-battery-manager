/**
 * The seam inside the core of the back-up (0.7.2, M177), version 3: what
 * KERN-A (lists, file, merge, service, api.ts) and KERN-S (link, change, side,
 * app.ts) make for each other. Becomes lib/backup/inside.ts as it stands.
 *
 * Each side gets the other one handed in (`CoreSide`, `ChangeSide`), nobody
 * imports it: so both can build and test with a small stand-in, and only
 * app.ts puts the two together.
 *
 * Only types: no code, nothing to run.
 */
import type { Storage } from '../db/types';
import type { StatusCode } from '../ems/profile-wait';
import type {
  BackupGot,
  BackupHole,
  BackupLine,
  BackupOwn,
  BackupPart,
  BackupPowers,
  BackupPrevious,
  BackupResult,
  BackupSpan,
  BackupSum,
  BackupTodo,
  BackupView,
} from './types';

/** Settings of the app, key -> value. */
export type Kept = Record<string, unknown>;

/** The settings of Homey, as far as this needs them. */
export interface SettingsStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  unset(key: string): void;
}

// ---------------------------------------------------------------- the devices

/** A device of this app, as the file keeps it and as Homey has it now. */
export interface OwnDevice {
  /** Its number in Homey. */
  id: string;
  kind: BackupOwn['kind'];
  name: string;
  /**
   * What tells the thing itself apart, as codes (the first 12 figures of
   * SHA-256), never a number or an address. battery, pv, p1meter: one, of
   * data.id. plug: of every hash in its store (`storedHashes`); none = not
   * known. Its place at the battery is no code: another plug can come there.
   */
  codes: string[];
  /** battery: max_charge_power and max_discharge_power as set in Homey. */
  powers?: BackupPowers;
  /** battery, p1meter: what else can be chosen there (`own.ts`, SETS). */
  sets?: Record<string, string>;
}

/**
 * KERN-S, link.ts. Which device of then is which one of now. `said`: what the
 * user answered (null: none of them). `atBattery`: the plugs of then that
 * measured the battery. `ids`: old -> new, only where the number changed.
 */
export type LinkOwn = (
  then: readonly OwnDevice[],
  now: readonly OwnDevice[],
  said: ReadonlyMap<string, string | null>,
  atBattery: ReadonlySet<string>
) => { ids: Map<string, string>; own: BackupOwn[] };

// ------------------------------------------------------------------- the file

/** The first line of the file, readable: known before anything is unpacked. */
export interface FileLabel {
  app: 'nl.syscheck.ems';
  /** The version of the app that made it. */
  v: string;
  /** Shape of the file; shape of the database. Only a newer one is refused. */
  form: 1;
  schema: number;
  madeMs: number;
  zone: string;
  /** Code of the Homey: SHA-256 of 'hbm' + its cloud id; null: not known. */
  homey: string | null;
  span: BackupSpan;
  /** Whole days of before the day of `madeMs`. */
  sum: BackupSum;
  /** Rows per table. */
  rows: Record<string, number>;
  /** Bytes unpacked and packed, and SHA-256 of the packed part. */
  full: number;
  bytes: number;
  sha256: string;
}

/** Meta `backup`, only in the file: everything that is not a row. */
export interface FileInside {
  label: FileLabel;
  settings: Kept;
  own: OwnDevice[];
  /** [S] Never put back, only told: "ook ingrijpen" was on, and Live. */
  intervene: boolean;
  live: boolean;
}

// ------------------------------------------------------------------ the merge

export interface MergeOpts {
  zone: string;
  nowS: number;
  /**
   * 0: everything. Else only the last part: from the begin of the hour of the
   * first quarter that was not closed when the first part began (meta
   * sum_quarter_next of now, read before the first part), never from the
   * moment of the tap: a quarter that was over but not closed yet got lost.
   */
  sinceS: number;
  /** What the first part answered; only with `sinceS`. */
  first?: MergeFirst;
  /** Devices (numbers of now) that were paired again: their meters began at 0. */
  repaired: readonly string[];
  /** Days the minutes are kept: the longest of the two. */
  rawDays: number;
  /** The battery of the plan (number of now): since when is it empty. */
  battery: string | null;
  settings: 'backup' | 'now';
  /**
   * [S] true at the start of the app: the database guards itself (journal and
   * waiting for the disk). false in the running app: the work file is thrown
   * away when that stops halfway.
   */
  safe: boolean;
  /** After every 25 ms of work; rests in the running app, not at the start. */
  breathe: () => Promise<void>;
  step?: (pct: number) => void;
}
export interface MergeFirst {
  joinS: number | null;
  oldRows: number;
  backTo: number | null;
}
export type Merged =
  /** Nothing to add: every day of the file is there. */
  | { did: 'same' }
  /** The quarter of the back-up is not over: from this moment (epoch s). */
  | { did: 'wait'; tillS: number }
  | {
      did: 'merged';
      first: MergeFirst;
      /** The first day that got something of now. */
      firstDay: string | null;
      hole: BackupHole | null;
    };
/** KERN-A, merge.ts. Files, not connections: it opens and closes them itself. */
export type Merge = (
  workFile: string,
  nowFile: string,
  o: MergeOpts
) => Promise<Merged>;

export interface SettingsIn {
  choice: 'backup' | 'now';
  /** Of the file, in the numbers of now. */
  back: Kept;
  now: Kept;
  /** The moment of the back-up, the first moment of now that came in, now. */
  madeMs: number;
  joinMs: number;
  nowMs: number;
  zone: string;
}
export interface SettingsOut {
  set: Kept;
  unset: string[];
  /** For the list, as device numbers. */
  unrecorded: string[];
  planned: { ids: string[]; night: boolean; away: boolean } | null;
}

/** What KERN-S needs of KERN-A. Pure, but for `merge`. */
export interface CoreSide {
  merge: Merge;
  settingsAfter: (i: SettingsIn) => SettingsOut;
  /** Whole days of before this day, from the rows as they stand. */
  sumOf: (
    storage: Pick<Storage, 'readContextFor'>,
    before: string
  ) => BackupSum;
  /** Days that are still to be worked out again (`counting`). */
  daysLeft: (storage: Pick<Storage, 'getMeta'>, today: string) => number;
  /** The settings that are the user's, and those of what goes on now. */
  KEEP: readonly string[];
  RUN: readonly string[];
}

// ----------------------------------------------------------------- the change

/** All is ready: what the next start of the app needs to change over. */
export interface Ready {
  /** The name of the work file (hbm-….work), complete and on the disk. */
  work: string;
  choice: 'backup' | 'now';
  back: Kept;
  intervene: boolean;
  /** Live was on when the back-up was made, or when its file was chosen. */
  live: boolean;
  own: OwnDevice[];
  /** Old number -> number of now, of the devices that were paired again. */
  ids: Array<[string, string]>;
  madeMs: number;
  zone: string;
  sinceS: number;
  first: MergeFirst;
  repaired: string[];
  rawDays: number;
  battery: string | null;
  span: BackupSpan;
  hole: BackupHole | null;
  /**
   * What the start has to count again: the whole days of before `before`, taken
   * from the file itself before anything of now came in. `before`: the day of
   * the back-up, or the first day that got something of now when that is
   * earlier (from there on the app works the days out again: no false alarm).
   */
  sum: BackupSum;
  before: string;
}

/**
 * Meta `restore`, in the database that is in use: where the change stands, in
 * four parts. The database keeps it for sure; of the settings of Homey nobody
 * knows when. Never in a back-up, and never out of one.
 */
export interface RestoreNote {
  /** What the next start has to do. */
  wait: WaitTake | WaitUndo | null;
  /** This database came out of a change. */
  use: InUse | null;
  /** The other set that is kept, one at most. */
  prev: PrevNote | null;
  /** The settings of the user when this database was left: the way back. */
  was: Kept | null;
  /** How the last change ended, until it is read. */
  said: Said | null;
}
export type WaitTake = Ready & { k: 'take'; untilMs: number } & (
    | { step: 'ready' }
    /** `to`: its name as a database. `tries`: starts that began it. */
    | { step: 'changing'; to: string; tries: number }
  );
export interface WaitUndo {
  k: 'undo';
  /** leaving: begun, so the next start finishes it whatever the clock says. */
  step: 'ready' | 'leaving';
  untilMs: number;
}
export interface InUse {
  /** applying: its settings are not in yet. */
  step: 'applying' | 'trial' | 'done';
  /** The database it came from. */
  from: string;
  after: SettingsOut | null;
  choice: 'backup' | 'now';
  /** As in `Ready`: for "Doe dit nog". */
  intervene: boolean;
  live: boolean;
  own: OwnDevice[];
  ids: Array<[string, string]>;
  facts: NonNullable<BackupResult['facts']>;
  /** The set of an earlier time: goes away at `done`, not before. */
  drop: string | null;
  /** The lines of the list the user answered with "hoeft niet". */
  off: Array<BackupTodo['k']>;
  atMs: number;
  /** trial: the change, the last start, and the starts since the change. */
  sinceMs?: number;
  startedMs?: number;
  starts?: number;
  /** It ran for a minute: from then on a start leaves every setting alone. */
  settled?: boolean;
}
export interface PrevNote {
  name: string;
  kind: BackupPrevious['kind'];
  atMs: number;
  span: BackupSpan | null;
}
export interface Said {
  did: Exclude<BackupResult['did'], 'changed'>;
  of: 'take' | 'undo';
  atMs: number;
  /** For the log: starts, tries, broken, failed, late, steers, gone. */
  why?: string;
  /** failed: the database that did not do; goes away with "Goed". */
  failed?: string;
  /** undone: what is in use now. */
  to?: { atMs: number; kind: BackupPrevious['kind'] };
  /** undone: Niet thuis was on or planned then; ended, and told (`planned`). */
  away?: true;
}

/** What the running app shows of itself while the change is on trial. */
export interface TrialSeen {
  nowMs: number;
  /** The last minute that was recorded, and whether recording is on at all. */
  minuteMs: number | null;
  recording: boolean;
  /** The last run of the plan; is there one; a known reason why not. */
  ranMs: number | null;
  plan: boolean;
  code: StatusCode | null;
  /** The app is on Uit: it plans nothing. */
  off: boolean;
  /** The database is open (not the plain files). */
  sqlite: boolean;
}

export interface StartDeps {
  settings: SettingsStore;
  /** '/userdata'. */
  dir: string;
  now: () => number;
  core: CoreSide;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}
/**
 * later: something in the way; the next start tries again. no_room cannot be
 * written down: the side keeps it in memory, to show it.
 */
export type StartDid =
  | 'nothing'
  | 'changed'
  | 'trial'
  | 'failed'
  | 'undone'
  | 'expired'
  | 'refused'
  | 'no_room'
  | 'later';
/** KERN-S, change.ts. The first thing in onInit; never throws. */
export type AtStart = (d: StartDeps) => Promise<StartDid>;

/** What KERN-A needs of KERN-S (lib/backup/side.ts, made in app.ts). */
export interface ChangeSide {
  /** [S] May the change, or the way back, begin? */
  steers(): BackupView['steers'];
  /** The devices of this app that are in Homey now. */
  own(): OwnDevice[];
  link: LinkOwn;
  /**
   * Writes down that the next start may change over, valid for an hour; gives
   * until when. Throws when it cannot be written: then nothing has changed.
   */
  ready(r: Ready): number;
  /** The same for the way to the other set; null: there is none, or it steers. */
  undo(): number | null;
  /** Not after all, or the hour is over (`late`). */
  drop(late: boolean): void;
  forget(): void;
  /** What waits for a start, how the last change went, the other set. */
  view(): {
    waiting: { kind: 'take' | 'undo'; untilMs: number } | null;
    result: BackupResult | null;
    previous: BackupPrevious | null;
  };
  line(): BackupLine | null;
  /** [S] One order. False: not now (the app steers, or no answer). */
  self(): Promise<boolean>;
  /** [S] The powers of then in Homey; no order. */
  limits(): Promise<boolean>;
  done(k: BackupTodo['k']): void;
  seen(): void;
}

// ---------------------------------------------------------------- the service

export interface ServiceDeps {
  /** null: no SQLite on this Homey. undefined: not open yet. */
  storage: () => Storage | null | undefined;
  settings: SettingsStore;
  dir: string;
  now: () => number;
  zone: () => string;
  version: () => string;
  homeyId: () => Promise<string | null>;
  /** Every device Homey shows the app: only to know the Homey again. */
  deviceIds: () => Promise<ReadonlySet<string>>;
  side: ChangeSide;
  later: (fn: () => void, ms: number) => unknown;
  /** One row among the events of the app (Hulp, Systeem, export). */
  noteEvent: (text: string, data: unknown) => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}
/** KERN-A, service.ts: class BackupService implements Service. */
export interface Service {
  view(): BackupView;
  ask(body: unknown): Promise<BackupView>;
  part(id: string, at: number): Promise<BackupPart>;
  put(body: unknown): Promise<BackupGot>;
  line(): BackupLine | null;
  /** app.ts: Homey warned the app; `count` of Homey, when it says so. */
  warned(kind: 'memory' | 'cpu', count: number | null): void;
}
