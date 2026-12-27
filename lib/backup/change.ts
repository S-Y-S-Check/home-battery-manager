import { isDatabaseName, newDatabaseName } from '../db/open-storage';
import { AWAY_KEY, readAway, type AwayPeriod } from '../ems/away';
import { GROUP_KEY } from '../ems/group-guard';
import { GROUP_RESTORE_META } from '../ems/group-restore';
import { MAINS_KEY } from '../ems/mains';
import { readSocketChecks, SOCKET_CHECK_META } from '../ems/socket-check';
import { EMS_MODE_KEY, NO_OTHER_EMS_KEY, readEmsMode } from '../ems/steer';
import { describeError } from '../logger';
import { DATABASE_NAME_KEY } from '../recorder/selection';
import { careful, plugChecks } from './care';
import { folderOf, troubleOf, type Disk } from './disk';
import type {
  AtStart,
  InUse,
  Kept,
  PrevNote,
  RestoreNote,
  Said,
  SettingsStore,
  StartDeps,
  StartDid,
  TrialSeen,
  WaitTake,
} from './inside';
import { NO_END, plannedEnds, type PlannedEnds } from './todo';

/**
 * 0.7.2 [S]: the change to a back-up that is put back, and the way back (M177).
 *
 * All the long work is done before it, while the app simply runs and nothing
 * has changed yet. What is left is a few small steps at the next start of the
 * app, before anything else of it: the last part of the days of now comes in,
 * the file gets its name as a database, the settings change. After that the app
 * is on trial for ten minutes; when it does not go well it goes back by itself.
 *
 * Where it stands is one note (`RESTORE_META`) in the database that is in use:
 * of the settings of Homey nobody knows when they are on the disk. Every step
 * can be done again, so whatever stops the app, at whatever moment, the next
 * start goes on: everything as it was, or everything new. Never half, never an
 * order to the battery, and never a start that does not end.
 *
 * Without that note nothing here does anything (`startsPlain`).
 */

/** Where the change stands (`RestoreNote`); absent or empty: nowhere. */
export const RESTORE_META = 'restore';
/** Only in the file of a back-up: its label and settings (`FileInside`). */
const FILE_META = 'backup';
/**
 * [S] App setting: Live may only be switched on by hand. After every change,
 * back as well, and also when the settings of now were kept: a flow of the user
 * would else start steering on data that he has not looked at yet.
 */
export const LIVE_BY_PAGE_KEY = 'liveByPage';

/** [S] What Live and the guard of the group still have to give back. */
export const LIVE_DUE_META = 'liveDue';
/** And which battery that is, with more than one. */
const LIVE_PIN_META = 'livePin';

const MINUTE = 60_000;
/** So long the user has to start the app again. */
export const READY_MS = 60 * MINUTE;
/** The trial, and how long the app may take to make a plan. */
export const TRIAL_MS = 10 * MINUTE;
export const LATE_AFTER_MS = 30 * MINUTE;
/** After this long the settings are the user's (`InUse.settled`). */
export const SETTLED_MS = MINUTE;
/** In this time a start too many goes back by itself; later the user does. */
const BACK_WITHIN_MS = 24 * 60 * MINUTE;
const MAX_TRIES = 2;
const MAX_STARTS = 3;

/** Temporary files of a back-up: the only ones that ever go by themselves. */
const TEMP = /^hbm-[0-9a-f]{32}\.(part|work|pack)(-wal|-shm|-journal)?$/;
const WORK = /^hbm-[0-9a-f]{32}\.work$/;

/** Settings that have to be as they are here. */
interface Wanted {
  set: Kept;
  unset: string[];
}

/** The note, with what only this side needs beside the seam. */
export interface Note extends RestoreNote {
  use: Use | null;
  said: SaidNote | null;
  /**
   * The settings of `was` came back here, and the app has not run for a minute
   * since. Homey can lose them with the power: the next start looks. `old`:
   * what they were before; `from`: the name they can still have of a database.
   */
  back?: Wanted & { old: Kept | null; from: string };
  /** Databases that are kept no longer and may still be on the disk. */
  rid?: string[];
  /** Answered with "Hoeft niet" after going to the other set. */
  off?: InUse['off'];
}
export interface Use extends InUse {
  /** Until when what was set ready then counts (`todo.ts`). */
  ends?: PlannedEnds | null;
  /** The fuse box is not just as in the back-up: now asked for more care. */
  fuse?: boolean;
  /** Its message was given; that there is no plan was told; "Goed". */
  told?: true;
  lateTold?: true;
  read?: true;
}
export interface SaidNote extends Said {
  told?: true;
  /** The fuse box is not just as in that set: the latest asked for more care. */
  fuse?: true;
  /** `away`: until when that would have been. */
  awayUntilMs?: number;
}

const EMPTY: Note = {
  wait: null,
  use: null,
  prev: null,
  was: null,
  said: null,
};

export function noteOf(raw: string | null): Note {
  try {
    return { ...EMPTY, ...(JSON.parse(String(raw)) as Partial<Note> | null) };
  } catch {
    return { ...EMPTY };
  }
}

export const fileOf = (name: string): string => `${name}.sqlite`;

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What is answered about the fuse box; "ook ingrijpen" has its own line. */
const fuse = (s: Kept): unknown[] => [
  { ...(s[GROUP_KEY] as object | undefined), intervene: false },
  s[MAINS_KEY],
];

/** Another result; the database of an attempt that failed before goes. */
export function withSaid(note: Note, said: SaidNote | null): Note {
  const failed = note.said?.failed;
  return {
    ...note,
    said,
    ...(failed === undefined || failed === said?.failed
      ? {}
      : { rid: [...(note.rid ?? []), failed] }),
  };
}

// ------------------------------------------------------------- the settings

/** The settings of the user as they are now. */
const snapshot = (set: SettingsStore, keys: readonly string[]): Kept =>
  Object.fromEntries(
    keys
      .map((k): [string, unknown] => [k, set.get(k)])
      .filter(([, v]) => !same(v, null))
  );

/** All of them, also when one is refused: then the first error at the end. */
function put(set: SettingsStore, want: Wanted): void {
  const wrong: unknown[] = [];
  const each = (f: () => void): void => {
    try {
      f();
    } catch (error) {
      wrong.push(error);
    }
  };
  for (const [k, v] of Object.entries(want.set)) each(() => set.set(k, v));
  for (const k of want.unset) each(() => set.unset(k));
  if (wrong.length > 0) throw wrong[0];
}

/**
 * Those that Homey did not keep: they are still what they were before (`old`;
 * null: not known, then all of them). One that is something else again was
 * chosen since, and stays.
 */
function putAgain(set: SettingsStore, want: Wanted, old: Kept | null): void {
  const lost = (k: string, v: unknown): boolean => {
    const is = set.get(k);
    return !same(is, v) && (old === null || same(is, old[k]));
  };
  put(set, {
    set: Object.fromEntries(
      Object.entries(want.set).filter(([k, v]) => lost(k, v))
    ),
    unset: want.unset.filter(k => lost(k, null)),
  });
}

/**
 * [S] Niet thuis that was on, or still to come, when that set was left: it ends
 * there, or Live would count with an empty house. Null: there was none.
 */
function endedAway(
  was: Kept,
  leftMs: number,
  nowMs: number
): { was: Kept; untilMs: number } | null {
  const away = readAway(was[AWAY_KEY], nowMs);
  const endOf = (p: AwayPeriod): number => p.untilMs ?? NO_END;
  const last = Math.max(0, ...away.periods.map(endOf));
  if (last <= nowMs) return null;
  const cut = (p: AwayPeriod): AwayPeriod[] =>
    p.fromMs >= leftMs ? [] : [{ ...p, untilMs: Math.min(endOf(p), leftMs) }];
  return {
    was: {
      ...was,
      [AWAY_KEY]: { ...away, periods: away.periods.flatMap(cut) },
    },
    untilMs: last,
  };
}

// --------------------------------------------------------------- the change

type Changing = Extract<WaitTake, { step: 'changing' }>;

/** What one start of the app does. */
class Start {
  /** The settings of the user, and those of what goes on now. */
  private readonly keys: readonly string[];

  constructor(
    private readonly d: StartDeps,
    private readonly disk: Disk
  ) {
    this.keys = [...new Set([...d.core.KEEP, NO_OTHER_EMS_KEY, ...d.core.RUN])];
  }

  async run(): Promise<StartDid> {
    const { settings, now } = this.d;
    const kept = settings.get(DATABASE_NAME_KEY);
    if (!isDatabaseName(kept)) return 'nothing'; // a new installation
    let name = kept;
    let note = this.look(name);
    if (note === 'held') return 'later';
    if (note === null || note === 'broken') {
      // Never an empty app without a word. Is there a database of ours that
      // changed over to this one, or came back from it?
      const from = this.partnerOf(name);
      if (from === null) return 'nothing'; // the app sees to it, as ever
      if (note === 'broken' && from.note.wait?.step === 'changing') {
        const said = this.said('failed', 'take', 'broken', name);
        this.goBack(from.name, said, name);
        return 'failed';
      }
      // Its name is lost, or this name is of before: once more from there.
      settings.set(DATABASE_NAME_KEY, from.name);
      ({ name, note } = from);
    }
    const { wait } = note;
    if (
      wait?.step === 'ready' &&
      now() < wait.untilMs - READY_MS - 5 * MINUTE
    ) {
      return 'later'; // Homey just started: its clock is not right yet
    }
    if (wait?.k === 'undo') return this.undo(name, note);
    if (wait?.k === 'take') return this.take(name, note, wait);
    return this.inUse(name, note);
  }

  // -------------------------------------------------- the notes on the disk

  private read(name: string): Note {
    return this.disk.open(fileOf(name), db => noteOf(db.get(RESTORE_META)));
  }

  private write(name: string, note: Note): void {
    this.disk.open(fileOf(name), db =>
      db.set(RESTORE_META, JSON.stringify(note))
    );
  }

  /** The same, and why not; null: there is no such file. */
  private look(name: string): Note | 'held' | 'broken' | null {
    if (!this.disk.has(fileOf(name))) return null;
    try {
      return this.read(name);
    } catch (error) {
      const what = troubleOf(error, () => this.disk.free());
      this.d.error(`Database ${what}:`, describeError(error));
      return what === 'broken' ? 'broken' : 'held';
    }
  }

  /** The note, when it is there and can be read. */
  private noteAt(name: string): Note | null {
    const note = this.look(name);
    return typeof note === 'string' ? null : note;
  }

  /** A database of ours that was changing over to this one, or came from it. */
  private partnerOf(name: string): { name: string; note: Note } | null {
    for (const file of this.disk.list()) {
      const other = /^(.+)\.sqlite$/.exec(file)?.[1];
      const note = isDatabaseName(other) ? this.noteAt(other) : null;
      const wait = note?.wait;
      if (
        (wait?.step === 'changing' && wait.to === name) ||
        note?.back?.from === name
      ) {
        return { name: other!, note: note! };
      }
    }
    return null;
  }

  private said(
    did: Said['did'],
    of: Said['of'],
    why: string,
    failed?: string
  ): Said {
    const atMs = this.d.now();
    return { did, of, atMs, why, ...(failed === undefined ? {} : { failed }) };
  }

  // --------------------------------------------------------- files that go

  /**
   * The temporary files: nothing waits for them any more. Never throws. And a
   * database that did not do, when its place is needed now; the others that are
   * kept no longer (`rid`) go when the app runs (`side.ts`).
   */
  private clean(name?: string): void {
    try {
      if (name !== undefined) this.disk.remove(fileOf(name));
      for (const f of this.disk.list()) if (TEMP.test(f)) this.disk.remove(f);
    } catch (error) {
      this.d.error('Temporary files stay:', describeError(error));
    }
  }

  // ------------------------------------------------------------ may it begin

  /** [S] Not in Live, and the battery regulates itself again. */
  private mayBegin(name: string): boolean {
    if (readEmsMode(this.d.settings.get(EMS_MODE_KEY)) === 'live') return false;
    return this.disk.open(fileOf(name), db =>
      [LIVE_DUE_META, GROUP_RESTORE_META].every(k => (db.get(k) ?? '') === '')
    );
  }

  /** Nothing comes of it, and nothing has changed. */
  private not(name: string, note: Note, said: Said): StartDid {
    this.clean();
    this.write(name, { ...withSaid(note, said), wait: null });
    return said.did;
  }

  /** The note it all begins with could not be written: nothing has changed. */
  private notBegun(
    name: string,
    note: Note,
    of: Said['of'],
    error: unknown
  ): StartDid {
    const what = troubleOf(error, () => this.disk.free());
    this.d.error(`The change is not begun (${what}):`, describeError(error));
    if (what !== 'full') return 'later';
    try {
      // This gives its file back, so there may be room for the outcome.
      return this.not(name, note, this.said('no_room', of, 'full'));
    } catch {
      return 'no_room'; // the side of the running app keeps it
    }
  }

  // ------------------------------------------------------------ the way back

  /** What the settings have to be in the set `note` is of. */
  private wantedOf(was: Kept): Wanted {
    return {
      set: {
        ...Object.fromEntries(
          this.keys.filter(k => was[k] !== undefined).map(k => [k, was[k]])
        ),
        // [S] Never on its own, and Live only by hand.
        [EMS_MODE_KEY]: 'shadow',
        [LIVE_BY_PAGE_KEY]: true,
      },
      unset: this.keys.filter(k => was[k] === undefined),
    };
  }

  /** The settings back, whatever goes wrong with one, and the name as last. */
  private putBack(want: Wanted, name: string): void {
    try {
      put(this.d.settings, want);
    } catch (error) {
      this.d.error('A setting did not come back:', describeError(error));
    }
    this.d.settings.set(DATABASE_NAME_KEY, name);
  }

  /** The trial of the set that is in use again begins anew. */
  private onTrialAgain(use: Use | null): Use | null {
    const atMs = this.d.now();
    return use?.step === 'trial'
      ? { ...use, sinceMs: atMs, startedMs: atMs, starts: 0 }
      : use;
  }

  /**
   * It did not work: everything of `name` as it was before it began. Its note
   * says that it is changing until all of that is done, so a stop here is a try
   * that did not work either. `lost`: the database it was changing over to; one
   * that is damaged is kept until the user read of it (`said.failed`).
   */
  private goBack(name: string, said: Said, lost: string): void {
    const note = this.read(name);
    const want = this.wantedOf(note.was!);
    this.putBack(want, name);
    // Now nothing points to it any more; and it makes room for the note.
    const goes = said.failed === undefined;
    this.clean(goes ? lost : undefined);
    const next = withSaid(note, said);
    try {
      this.write(name, {
        ...next,
        wait: null,
        use: this.onTrialAgain(note.use),
        back: { ...want, old: null, from: lost },
        // With the power it could come back, and then nobody would know of it.
        ...(goes ? { rid: [...(next.rid ?? []), lost] } : {}),
      });
    } catch (error) {
      // All is back already. The side of the running app keeps the outcome.
      this.d.error('The way back is not noted:', describeError(error));
    }
  }

  /**
   * From the set in use to the other one, with its settings of when it was
   * left. [S] What the app still owes the battery goes along first: the
   * database that is left cannot give it back any more.
   *
   * The note of the other one is written before anything changes, and says that
   * its settings have to be here: so this can stop anywhere and be done again.
   * `said.to`: the user asked for it; without it the app goes back by itself.
   */
  private goTo(from: string, to: string, said: Said): void {
    const note = this.read(to);
    const was = note.was!;
    const { left, owed } = this.disk.open(fileOf(from), db => ({
      left: noteOf(db.get(RESTORE_META)),
      owed: [LIVE_DUE_META, GROUP_RESTORE_META, LIVE_PIN_META].map(
        (k): [string, string] => [k, db.get(k) ?? '']
      ),
    }));
    const old = left.was;
    if (owed.some(([k, v]) => k !== LIVE_PIN_META && v !== '')) {
      this.disk.open(fileOf(to), db => {
        for (const [k, v] of owed) db.set(k, v);
      });
    }
    // Asked for, days later: nobody is still away as then. By itself is within
    // the hour, and then everything is exactly as it was.
    const asked = said.to;
    const away =
      asked === undefined ? null : endedAway(was, asked.atMs, said.atMs);
    // [S] And of the wiring of the house the set that is left knows the latest.
    const care = asked === undefined || old === null ? {} : careful(was, old);
    const want = this.wantedOf({ ...(away?.was ?? was), ...care });
    if (asked !== undefined && old !== null) {
      this.prove(to, plugChecks(was, old));
    }
    const next: Note = {
      ...withSaid(note, {
        ...said,
        ...(Object.keys(care).length === 0 ? {} : { fuse: true as const }),
        ...(away === null
          ? {}
          : { away: true as const, awayUntilMs: away.untilMs }),
      }),
      wait: null,
      use: this.onTrialAgain(note.use),
      back: { ...want, old, from },
      off: [],
    };
    if (asked !== undefined) {
      const kind = asked.kind === 'before' ? 'after' : 'before';
      next.prev = { name: from, kind, atMs: said.atMs, span: null };
      // One other set at most, and what the one that is left had to throw away.
      const rid = [
        ...(next.rid ?? []),
        note.prev?.name,
        left.said?.failed,
        ...(left.rid ?? []),
      ].filter(x => x !== undefined);
      if (rid.length > 0) next.rid = rid;
    }
    this.write(to, next);
    // From here on nothing may stop it: the other one is in use.
    this.putBack(want, to);
    this.clean();
  }

  /** [S] In that database: these plugs at a battery prove themselves first. */
  private prove(name: string, checks: ReturnType<typeof plugChecks>): void {
    if (Object.keys(checks).length === 0) return;
    this.disk.open(fileOf(name), db => {
      const all = readSocketChecks(db.get(SOCKET_CHECK_META));
      db.set(SOCKET_CHECK_META, JSON.stringify({ ...all, ...checks }));
    });
  }

  /** "Zet die terug": to the set that is kept beside this one. */
  private undo(name: string, first: Note): StartDid {
    const { prev } = first;
    const wait = first.wait!;
    // Once begun it is finished, whatever the clock says.
    if (wait.step === 'ready') {
      if (this.d.now() > wait.untilMs) {
        return this.not(name, first, this.said('expired', 'undo', 'late'));
      }
      if (!this.mayBegin(name)) {
        return this.not(name, first, this.said('refused', 'undo', 'steers'));
      }
    }
    const other = prev === null ? null : this.look(prev.name);
    if (other === 'held') return 'later';
    if (prev === null || other === null || other === 'broken' || !other.was) {
      // What is left of it goes when the user read of it.
      const said = this.said('failed', 'undo', 'gone', prev?.name);
      return this.not(name, { ...first, prev: null }, said);
    }
    if (wait.step === 'ready') {
      try {
        this.write(name, {
          ...first,
          was: snapshot(this.d.settings, this.keys),
          wait: { k: 'undo', step: 'leaving', untilMs: wait.untilMs },
        });
      } catch (error) {
        return this.notBegun(name, first, 'undo', error);
      }
    }
    const said: Said = {
      ...this.said('undone', 'undo', 'asked'),
      to: { atMs: prev.atMs, kind: prev.kind },
    };
    try {
      this.goTo(name, prev.name, said);
    } catch (error) {
      // Before anything changed: here everything is as it was.
      return this.notBegun(name, first, 'undo', error);
    }
    return 'undone';
  }

  // ------------------------------------------------- the back-up put back

  private async take(
    name: string,
    first: Note,
    wait: WaitTake
  ): Promise<StartDid> {
    if (wait.step === 'ready' && this.d.now() > wait.untilMs) {
      return this.not(name, first, this.said('expired', 'take', 'late'));
    }
    // [S] At every try: the app can have run in between.
    if (!this.mayBegin(name)) {
      const note =
        wait.step === 'changing' ? this.takeBack(first, wait) : first;
      return this.not(name, note, this.said('refused', 'take', 'steers'));
    }
    // Counted before it begins, or a start that never ends is done for ever.
    // First of all the settings of now, kept with their own database.
    const begun = wait.step === 'changing';
    const w: Changing = begun
      ? { ...wait, tries: wait.tries + 1 }
      : { ...wait, step: 'changing', to: newDatabaseName(), tries: 1 };
    if (w.tries > MAX_TRIES) {
      this.goBack(name, this.said('failed', 'take', 'tries'), w.to);
      return 'failed';
    }
    const was = begun ? first.was! : snapshot(this.d.settings, this.keys);
    try {
      this.write(name, { ...first, was, wait: w });
    } catch (error) {
      if (begun) throw error;
      return this.notBegun(name, first, 'take', error);
    }
    try {
      if (!this.disk.has(fileOf(w.to))) {
        await this.complete(name, w, was, first.prev?.name ?? null);
      }
      const made = this.disk.open(fileOf(w.to), db => {
        if (db.signals() === 0) throw new Error('nothing is in the new one');
        return noteOf(db.get(RESTORE_META));
      });
      this.useNow(w.to, made, made.use!);
      this.clean();
      return 'changed';
    } catch (error) {
      this.d.error('The change did not work:', describeError(error));
      this.goBack(name, this.said('failed', 'take', 'failed'), w.to);
      return 'failed';
    }
  }

  /**
   * An earlier try stopped halfway, and since then the user chose Live: that
   * stays on. Of the other settings those that were changed already come back.
   */
  private takeBack(note: Note, { to }: Changing): Note {
    const after = this.noteAt(to)?.use?.after;
    if (after) {
      const { set, unset } = this.wantedOf(note.was!);
      const { [EMS_MODE_KEY]: _mode, [LIVE_BY_PAGE_KEY]: _hand, ...mine } = set;
      putAgain(this.d.settings, { set: mine, unset }, after.set);
    }
    return { ...note, rid: [...(note.rid ?? []), to] };
  }

  /**
   * The last part of now into the work file, its days counted, and then its
   * name. Can be done again as often as needed: the last part comes in with the
   * safety of the database itself.
   */
  private async complete(
    name: string,
    w: Changing,
    was: Kept,
    drop: string | null
  ): Promise<void> {
    const { core, dir } = this.d;
    const nowMs = this.d.now();
    if (!WORK.test(w.work) || !this.disk.has(w.work)) {
      throw new Error('the work file is not there');
    }
    const r = await core.merge(`${dir}/${w.work}`, `${dir}/${fileOf(name)}`, {
      zone: w.zone,
      nowS: Math.floor(nowMs / 1000),
      sinceS: w.sinceS,
      first: w.first,
      repaired: w.repaired,
      rawDays: w.rawDays,
      battery: w.battery,
      settings: w.choice,
      safe: true,
      breathe: () => Promise.resolve(),
    });
    if (r.did === 'wait') throw new Error('its quarter is not over');
    const after = core.settingsAfter({
      choice: w.choice,
      back: w.back,
      now: was,
      madeMs: w.madeMs,
      joinMs: (w.first.joinS ?? w.sinceS) * 1000,
      nowMs,
      zone: w.zone,
    });
    this.disk.open(w.work, db => {
      // Once, and now: only the whole days that nothing of now came into.
      const sum = core.sumOf(db, w.before);
      const use: Use = {
        step: 'applying',
        from: name,
        after,
        choice: w.choice,
        intervene: w.intervene,
        live: w.live,
        own: w.own,
        ids: w.ids,
        facts: {
          span: w.span,
          hole: w.hole,
          sum,
          file: same(sum, w.sum) ? null : w.sum,
        },
        drop,
        off: [],
        atMs: nowMs,
        ends: plannedEnds(after.planned, was, w.back, nowMs, w.zone),
        fuse: w.choice === 'backup' && !same(fuse(after.set), fuse(w.back)),
      };
      db.set(FILE_META, '');
      // [S] Nothing that steers comes out of a file, whatever is in it.
      db.set(LIVE_DUE_META, '');
      db.set(GROUP_RESTORE_META, '');
      const prev: PrevNote = { name, kind: 'before', atMs: nowMs, span: null };
      const note: Note = { wait: null, use, prev, was: null, said: null };
      db.set(RESTORE_META, JSON.stringify(note));
    });
    // On the disk before it has its name, and then that name as well.
    this.disk.flush(w.work);
    this.disk.rename(w.work, fileOf(w.to));
    this.disk.flushNames();
  }

  /** The settings, the name of the database as the last of them, on trial. */
  private useNow(name: string, note: Note, use: Use): void {
    const { settings, now } = this.d;
    put(settings, use.after!);
    settings.set(LIVE_BY_PAGE_KEY, true);
    if (readEmsMode(settings.get(EMS_MODE_KEY)) === 'live') {
      settings.set(EMS_MODE_KEY, 'shadow'); // [S] whatever was in the file
    }
    settings.set(DATABASE_NAME_KEY, name);
    this.write(name, {
      ...note,
      use: {
        ...use,
        step: 'trial',
        sinceMs: now(),
        startedMs: now(),
        starts: 0,
        settled: false,
      },
    });
  }

  // ------------------------------------------------------- an ordinary start

  private inUse(name: string, note: Note): StartDid {
    const { settings, now } = this.d;
    this.clean();
    const { use, back } = note;
    if (use?.step === 'applying') {
      this.useNow(name, note, use);
      return 'trial';
    }
    const trial = use?.step === 'trial' ? use : null;
    // Null: that set is not to be had any more.
    const was = trial === null ? null : (this.noteAt(trial.from)?.was ?? null);
    // It falls over again and again: back by itself. After a day there is too
    // much of its own in it: then only the user decides.
    if (
      trial !== null &&
      was !== null &&
      trial.starts! >= MAX_STARTS &&
      now() - trial.sinceMs! < BACK_WITHIN_MS
    ) {
      const said = this.said('failed', 'take', 'starts', name);
      this.goTo(name, trial.from, said);
      return 'failed';
    }
    // Homey may not have stored the settings when the power went in the first
    // minute. After that minute each is left alone: it is a choice of the user.
    if (back !== undefined) {
      putAgain(settings, back, back.old);
    } else if (trial !== null && trial.settled !== true) {
      putAgain(settings, trial.after!, was);
      settings.set(LIVE_BY_PAGE_KEY, true);
    }
    if (trial === null) return 'nothing';
    this.write(name, {
      ...note,
      use: { ...trial, starts: trial.starts! + 1, startedMs: now() },
    });
    return 'trial';
  }
}

/** `atStart` on this folder. Whatever goes wrong here, the app itself starts. */
export async function startWith(d: StartDeps, disk: Disk): Promise<StartDid> {
  try {
    return await new Start(d, disk).run();
  } catch (error) {
    d.error('The change waits for the next start:', describeError(error));
    return 'later';
  }
}

export const atStart: AtStart = async d => {
  const disk = folderOf(d.dir);
  return disk === null ? 'nothing' : startWith(d, disk);
};

/**
 * Nothing waits, nothing is on trial and nothing is left over: then the app
 * starts as it always did, without a step in between. A look only: nothing is
 * written. When it cannot tell, `atStart` finds out.
 */
export function startsPlain(d: Pick<StartDeps, 'settings' | 'dir'>): boolean {
  const disk = folderOf(d.dir);
  if (disk === null) return true;
  try {
    if (disk.list().some(f => TEMP.test(f))) return false;
    const name = d.settings.get(DATABASE_NAME_KEY);
    if (!isDatabaseName(name)) return true;
    return disk.open(
      fileOf(name),
      db => (db.get(RESTORE_META) ?? '') === '',
      true
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the trial

/**
 * How does the trial go? Done: ten minutes on end, with a minute recorded (or
 * recording is off) and a run of the plan that gave a plan, or a known reason
 * why there is none. A run that failed for another reason does not count: in
 * the proof every run failed on a damaged database, and the trial passed.
 */
export function trialStep(
  startedMs: number,
  seen: TrialSeen
): 'busy' | 'late' | 'done' {
  const run = seen.nowMs - startedMs;
  const after = (ms: number | null): boolean => (ms ?? 0) > startedMs;
  const well =
    seen.sqlite &&
    (!seen.recording || after(seen.minuteMs)) &&
    after(seen.ranMs) &&
    (seen.plan || seen.code !== null || seen.off);
  if (well && run >= TRIAL_MS) return 'done';
  return run >= LATE_AFTER_MS ? 'late' : 'busy';
}
