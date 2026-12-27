/**
 * The seam between the core and the page of the back-up (0.7.2, M177), version 3.
 * Becomes lib/backup/types.ts as it stands: the core answers with it, the page
 * draws from it. The core sends codes, numbers and names, never sentences:
 * every sentence of the sheet is in locales/*.json under settings.backup.
 *
 * Times: `…Ms` = epoch ms. Dates: "YYYY-MM-DD" on the clock of Homey. Moments
 * for the eye: "YYYY-MM-DD HH:MM", the same clock.
 *
 * Only types: no code, nothing to run.
 */

export interface BackupSpan {
  days: number;
  from: string;
  to: string;
}
/** Nothing was measured from … to …. */
export interface BackupHole {
  from: string;
  to: string;
}
/**
 * Whole days of before the day of the back-up (or of before the first day that
 * got something of now, when that is earlier): use of the house, and money.
 */
export interface BackupSum {
  days: number;
  kwh: number;
  /** Null: no day of it has a price. */
  eur: number | null;
}

/** The job stopped by itself. Nothing of the app has changed. */
export type BackupFault =
  | { code: 'no_room'; needMb: number; freeMb: number }
  /** Known from the first bytes: the page says these five before it sends. */
  | { code: 'not_ours' }
  | { code: 'export' }
  /** `v` null: another shape of file, its version cannot be read. */
  | { code: 'newer'; v: string | null }
  | { code: 'half'; missingMb: number }
  | { code: 'damaged' }
  /** Only the app can tell. */
  | { code: 'other_homey' }
  | { code: 'other_zone'; zone: string }
  | { code: 'future' }
  | { code: 'make_failed' }
  | { code: 'merge_failed' }
  /** Homey asked for the third time to slow down (cpuwarn, memwarn). */
  | { code: 'homey_busy' };

export interface BackupChoice {
  id: string;
  name: string;
}
/** One device of this app that is in the back-up. */
export interface BackupOwn {
  /** Its number then: what {do:'link'} and {do:'ask'} name. */
  id: string;
  /** Its name then. */
  name: string;
  kind: 'battery' | 'pv' | 'p1meter' | 'plug';
  /**
   * same: it never left. linked: found under another number. ask: a plug, only
   * the user can tell which one. missing: not in Homey (yet).
   */
  state: 'same' | 'linked' | 'ask' | 'missing';
  /** linked: its name now, when that is another one. */
  now?: string;
  /** linked because the user said so: he may change his mind ({do:'ask'}). */
  said?: true;
  /** ask: the plugs it can be, the likeliest first; never empty. */
  choices?: BackupChoice[];
  /** This plug measured the battery: a wrong one is wrong steering. */
  atBattery?: true;
  /** Without this one there is no going on: not one battery is linked. */
  must?: true;
}

/** What is in the file that was checked, beside what the app has now. */
export interface BackupFound {
  madeAt: string;
  version: string;
  span: BackupSpan;
  /** Made by a later version of the app: what this one does not know stays out. */
  later?: true;
  /** False: every day of it is there already. Then there is nothing to put back. */
  adds: boolean;
  hole: BackupHole | null;
  own: BackupOwn[];
  /** The quarter in which the back-up was made is not over yet: so long. */
  waitMs: number | null;
  /** The set of data of an earlier time (its moment) goes away with this. */
  drops: string | null;
}

export interface BackupJob {
  /** 32 hex figures, new for every job; the parts name it. */
  id: string;
  /** undo: "Zet die terug" (only the step ready). */
  kind: 'make' | 'take' | 'undo';
  /**
   * make: copy > pack > made. take: receive > check > checked > merge > ready.
   * ready: the user has to start the app again, before `untilMs`.
   */
  step:
    | 'copy'
    | 'pack'
    | 'made'
    | 'receive'
    | 'check'
    | 'checked'
    | 'merge'
    | 'ready';
  /** 0..100 of this step; null = not known. */
  pct: number | null;
  /** Homey asked to slow down: the job goes on, slower. */
  slow?: true;
  /** made: to be fetched with GET /backup/part. */
  file?: { name: string; size: number; span: BackupSpan };
  /** receive: so much is in, of so much. */
  got?: number;
  size?: number;
  /** receive and later: of the label of the file. */
  madeAt?: string;
  /** checked, merge, ready. */
  found?: BackupFound;
  /** made, checked and ready: after this it is thrown away. */
  untilMs?: number;
  fault?: BackupFault;
}

/** "Doe dit nog": only what counts for this user, in this order. */
export type BackupTodo =
  /**
   * [S] Nobody steers, and the battery is on a fixed order (`watts`: + charges,
   * - gives), or the app has not heard yet what it is on. Button {do:'self'}.
   */
  | { k: 'battery'; mode: 'fixed'; watts: number }
  | { k: 'battery'; mode: 'unknown' }
  /** [S] The powers in Homey are not those of then. Button {do:'limits'}. */
  | { k: 'limits'; name: string; was: BackupPowers; is: BackupPowers }
  /**
   * [S] Other settings of an own device in Homey that are not those of then:
   * the name of each and what it was. Only told: the user puts them back.
   */
  | { k: 'sets'; name: string; was: Array<[string, string]> }
  /** Own devices that are not there. */
  | { k: 'missing'; names: string[] }
  /** Homey 13.7.1 and later: the user does not share them with the app. */
  | { k: 'hidden'; names: string[] }
  | { k: 'gone'; names: string[] }
  /** Ticked in the clean days, not in the back-up. `more`: beyond the names. */
  | { k: 'unrecorded'; names: string[]; more: number }
  /** [S] "Ook ingrijpen" was on in the back-up. */
  | { k: 'intervene' }
  /** Set ready in the clean days and not over yet. */
  | { k: 'planned'; names: string[]; night: boolean; away: boolean }
  /** Goes by itself, does not count as something to do. */
  | { k: 'counting'; days: number }
  /**
   * Only for who was on Live when the back-up was made or its file was chosen,
   * and not while `late`.
   * `fromMs`: it can go on from then; null: now.
   */
  | { k: 'live'; fromMs: number | null };
export interface BackupPowers {
  chargeW: number;
  dischargeW: number;
}

/** How the last change went. Stays until it is read, or the list is empty. */
export interface BackupResult {
  /**
   * changed: the back-up is back. undone: the user went to the other set.
   * failed: went back by itself. expired: not started again in time. refused:
   * the app steered the battery. no_room: the disk was full. Only the first two
   * changed anything.
   */
  did: 'changed' | 'undone' | 'failed' | 'expired' | 'refused' | 'no_room';
  /** expired, refused, no_room: which of the two it was about. */
  of: 'take' | 'undo';
  atMs: number;
  /**
   * changed: the app looks whether it goes well; until `done` Live cannot go
   * on. late: after half an hour there still is no plan.
   */
  trial?: { step: 'busy' | 'late' | 'done'; untilMs: number };
  /** changed: which settings were kept. */
  settings?: 'backup' | 'now';
  /** changed: the days of the back-up counted again, once, at that start. */
  facts?: {
    span: BackupSpan;
    hole: BackupHole | null;
    sum: BackupSum;
    /** Only when it is something else: what the file says. */
    file: BackupSum | null;
  };
  /** undone: the moment of the set that is in use now, and what it is. */
  to?: { at: string; kind: 'before' | 'after' };
  /**
   * changed and undone. Nothing left but `counting`, and the trial is done: the
   * card stays until {do:'seen'}, so it is never gone before it was read.
   */
  todo: BackupTodo[];
}

/**
 * The other set of data that is kept; one at most. Cannot be thrown away while
 * the change is on trial (`trial.step` busy or late): the way back needs it.
 */
export interface BackupPrevious {
  /** before: as it was before the back-up was put back. after: with it. */
  kind: 'before' | 'after';
  at: string;
  span: BackupSpan | null;
  size: number;
}

/** GET /backup, and the answer of every POST /backup. */
export interface BackupView {
  /**
   * old_homey: no SQLite, or no copy() in it, on this Homey. no_data: there is,
   * but the database did not open. starting: ask again in a moment.
   */
  can: 'yes' | 'old_homey' | 'no_data' | 'starting';
  /** Null: nothing was measured yet, so there is nothing to keep. */
  now: BackupSpan | null;
  /** The last back-up whose file was chosen again and found good. */
  last: { madeAt: string; span: BackupSpan; size: number } | null;
  /**
   * 0.7.3: when a later one was made since the app started, whose file was not
   * looked at yet. "No back-up yet" right after saving one was not true.
   */
  made?: string;
  /**
   * [S] Keeps putting back and going back shut. live: the app steers. owed: it
   * does not, but the battery has not confirmed that it regulates itself.
   */
  steers: 'live' | 'owed' | null;
  job: BackupJob | null;
  result: BackupResult | null;
  previous: BackupPrevious | null;
  /** What the last job cost, for who wants to know (Uitgebreid). */
  cost: BackupCost | null;
  /** Only in the answer to a POST: not done, somebody else's job is going on. */
  no?: 'busy';
}
export interface BackupCost {
  kind: 'make' | 'check' | 'merge';
  /** From begin to end, and of that at work (s). */
  tookS: number;
  cpuS: number;
  /** The highest memory of the app meanwhile (MB). */
  topMb: number;
  /** The longest the app stood still (ms), and warnings of Homey. */
  stillMs: number;
  warned: number;
}

/** POST /backup. What does not fit now changes nothing: the answer says how it stands. */
export type BackupAsk =
  | { do: 'make' }
  /**
   * `head`: the first bytes of the file (at most 8 kB, base64), `size`: of the
   * whole file. The same file again goes on where it was (`job.got`).
   */
  | { do: 'take'; head: string; size: number }
  /** Look again: the devices, the battery, the clock. Forgets "none of them". */
  | { do: 'look' }
  /** The plug `old` is this one now; null: none of them. */
  | { do: 'link'; old: string; to: string | null }
  /** That answer was wrong: ask again. */
  | { do: 'ask'; old: string }
  /** `without`: go on though an own device is missing. */
  | { do: 'merge'; settings: 'backup' | 'now'; without?: true }
  /** "Zet die terug", after the warning was read. */
  | { do: 'undo' }
  /** Away with this job and its files; also "Toch niet". */
  | { do: 'stop' }
  /** "Gooi weg", after the warning was read. */
  | { do: 'forget' }
  /** [S] One order: the battery regulates itself. */
  | { do: 'self' }
  /** [S] The powers of then in Homey. */
  | { do: 'limits' }
  /** A line of the list that the app cannot see by itself, or need not be. */
  | { do: 'done'; k: Exclude<BackupTodo['k'], 'battery' | 'counting'> }
  /** "Goed": the result was read. changed, undone: only with an empty list. */
  | { do: 'seen' };

/**
 * GET /backup/part/:id/:at. At most 512 kB; `at` + the length of the bytes is
 * the next one. gone: that job is not there any more.
 */
export type BackupPart =
  | { id: string; at: number; size: number; b64: string }
  | { id: string; gone: true };

/** POST /backup/part. */
export interface BackupPut {
  id: string;
  at: number;
  b64: string;
}
/**
 * The answer is always how far it is, and the page goes on from there; it asks
 * nothing else meanwhile. null: that job is not there any more.
 */
export interface BackupGot {
  id: string;
  got: number | null;
}

/**
 * The one line on Vandaag, as `backup` in the answer of GET /ems/shadow; null =
 * no line. It jumps to the sheet. A message of the app says the same sentence.
 */
export type BackupLine =
  /** Start the app again: the back-up, or the other set, is ready. */
  | { k: 'restart'; of: 'take' | 'undo'; untilMs: number }
  /**
   * `n` never 0: with nothing left to do there is no line. `live`: only Live is
   * left, and from when it can go on (ms; null: now).
   */
  | { k: 'todo'; n: number; live?: number | null }
  /** No plan half an hour after the change. */
  | { k: 'late' }
  | { k: 'failed' }
  | { k: 'expired' | 'refused' | 'no_room'; of: 'take' | 'undo' };
