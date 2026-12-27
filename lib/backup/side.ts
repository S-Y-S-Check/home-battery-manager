import { DEVICE_ALIASES_META, readDeviceAliases } from '../ems/device-replace';
import { GROUP_RESTORE_META } from '../ems/group-restore';
import { GROUP_KEY, readGroupSettings } from '../ems/group-guard';
import { batteryOn, orderAloneText } from '../ems/battery-on';
import { dayWords, type MessageKind } from '../ems/messages';
import {
  EMS_MODE_KEY,
  readEmsMode,
  readSelfMode,
  SELF_MODE_KEY,
} from '../ems/steer';
import type { TextLang } from '../ems/text-lang';
import { trialNeed, type LiveNeed } from '../ems/live-needs';
import { isDatabaseName } from '../db/open-storage';
import { localTimestamp } from '../db/time';
import type { Storage } from '../db/types';
import { describeError } from '../logger';
import {
  DATABASE_NAME_KEY,
  readSelection,
  SELECTION_KEY,
} from '../recorder/selection';
import {
  fileOf,
  LATE_AFTER_MS,
  LIVE_DUE_META,
  noteOf,
  READY_MS,
  RESTORE_META,
  SETTLED_MS,
  TRIAL_MS,
  trialStep,
  withSaid,
  type Note,
  type Use,
} from './change';
import { troubleOf, type Disk } from './disk';
import type {
  ChangeSide,
  CoreSide,
  OwnDevice,
  Ready,
  SettingsStore,
  StartDid,
  TrialSeen,
} from './inside';
import { linkOwn } from './link';
import { batteryNow, unchosen, type OwnDevices } from './own';
import { changedText, lateText, notDoneText, undoneText } from './say';
import { openOf, plannedNow, todoOf, type TodoFacts } from './todo';
import type {
  BackupLine,
  BackupPrevious,
  BackupResult,
  BackupTodo,
  BackupView,
} from './types';

/**
 * 0.7.2 [S]: the running app beside the change at its start (`change.ts`): it
 * writes down that the next start may change over, looks how the trial goes,
 * keeps "Doe dit nog", and has the two buttons that touch the battery. One
 * object, made by app.ts; the service of the back-up (`service.ts`) and the
 * page only see `ChangeSide`.
 *
 * Without a note there is nothing it does, but for one thing: a battery that
 * was just added and goes on with an order of an earlier time is told once.
 */
export interface SideDeps {
  /** The database in use; null: not open (yet). */
  storage: () => Storage | null;
  /** The folder; null: this Homey has no SQLite. */
  disk: Disk | null;
  settings: SettingsStore;
  now: () => number;
  zone: () => string;
  lang: () => TextLang;
  core: Pick<CoreSide, 'daysLeft'>;
  /** What the start of this run did. */
  did: StartDid;
  own: OwnDevices;
  /** [S] Live steers, or it has not given the battery back yet. */
  holds: () => boolean;
  /**
   * [S] Another steering has the battery: its switch is on, or the user said
   * that there is one. An order it is on is no forgotten one then, and the app
   * never takes it away from there.
   */
  other: () => boolean;
  /** How the app runs: for the trial. */
  runs: () => Omit<TrialSeen, 'nowMs' | 'sqlite'>;
  /** Devices in use that Homey does not show the app, or has no longer. */
  gone: () => ReadonlyArray<{ name: string; hidden?: true }>;
  message: (kind: MessageKind, text: string) => Promise<void>;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

const MINUTE = 60_000;
const NOTHING: Note = noteOf(null);

/** Nothing left to know: the next start is an ordinary one again. */
const over = (n: Note): boolean =>
  n.wait === null &&
  n.prev === null &&
  n.said === null &&
  n.back === undefined &&
  n.rid === undefined &&
  (n.use === null || n.use.read === true);

export class BackupSide implements ChangeSide {
  readonly link = linkOwn;

  /** The note as this run has it; null: not read yet. */
  private note: Note | null = null;
  /** It stands in memory only: the disk was full. */
  private unsaved = false;
  /**
   * How long this run of the app lasts, in minutes that were counted and not
   * read from the clock: Homey can start with a wrong one and set it right.
   */
  private minutes = 0;
  /** The clock at the last of them. */
  private tickMs: number;
  /** Was Live on when the back-up of the other set was made? Null: not read. */
  private otherLive: boolean | null = null;
  private giving: Promise<boolean> | null = null;

  constructor(private readonly deps: SideDeps) {
    this.tickMs = deps.now();
  }

  /** When this run began, by the clock of now. */
  private began(): number {
    return this.tickMs - this.minutes * MINUTE;
  }

  /** Now, for how long something lasts: never more than a minute further. */
  private clock(): number {
    const since = this.deps.now() - this.tickMs;
    return this.tickMs + Math.min(Math.max(since, 0), MINUTE);
  }

  // --------------------------------------------------------------- the note

  private current(): Note {
    if (this.note !== null) return this.note;
    const storage = this.deps.storage();
    if (storage === null) return NOTHING;
    // On the plain files the note cannot be read: what the start did is known.
    const read = storage.layer === 1;
    this.note = noteOf(read ? storage.getMeta(RESTORE_META) : null);
    this.afterStart(read);
    return this.note;
  }

  /** A start that could not write down how it went: this run knows it. */
  private afterStart(read: boolean): void {
    const n = this.note!;
    const { did } = this.deps;
    if ((did === 'no_room' || did === 'failed') && (n.wait !== null || !read)) {
      const atMs = this.deps.now();
      const of = n.wait?.k ?? 'take';
      this.note = {
        ...withSaid(n, { did, of, atMs, why: 'not noted' }),
        wait: null,
      };
    }
  }

  /** That stands with the set that was left, when this one has no note of it. */
  private liveThere(n: Note): boolean {
    if (n.prev === null) return false;
    try {
      this.otherLive ??=
        this.deps.disk?.open(
          fileOf(n.prev.name),
          db => noteOf(db.get(RESTORE_META)).use?.live,
          true
        ) === true;
    } catch (error) {
      this.deps.error('The other set is not read:', describeError(error));
      this.otherLive = false;
    }
    return this.otherLive;
  }

  /** Into the database that is in use, and on the disk. Throws. */
  private save(next: Note): void {
    const storage = this.deps.storage();
    if (storage === null || storage.layer !== 1) {
      throw new Error('the database is not open');
    }
    const text = over(next) ? '' : JSON.stringify(next);
    storage.setMeta(RESTORE_META, text);
    if (storage.getMeta(RESTORE_META) !== text) {
      throw new Error('the note reads back wrong');
    }
    this.note = next;
    this.unsaved = false;
    try {
      const name = this.deps.settings.get(DATABASE_NAME_KEY);
      this.deps.disk?.flush(`${fileOf(String(name))}-wal`);
    } catch {
      // No such file in every way SQLite can work; then it waited itself.
    }
  }

  /** The same for what need not hold up anything: tried again later. */
  private keep(next: Note): void {
    try {
      this.save(next);
    } catch (error) {
      this.note = next;
      this.unsaved = true;
      this.deps.error('The note is not kept yet:', describeError(error));
    }
  }

  /** Databases that are kept no longer; never the one in use. */
  private sweep(): void {
    const n = this.note;
    if (n?.rid === undefined || this.unsaved) return;
    const { rid, ...left } = n;
    try {
      const all = this.withBehind(rid, n);
      // Noted first: with the first one goes what was known of the others. A
      // disk that is full for that needs the room all the more.
      this.keep({ ...n, rid: all });
      for (const name of all) this.deps.disk?.remove(fileOf(name));
      this.deps.disk?.flushNames();
    } catch (error) {
      this.deps.error('An older set stays for now:', describeError(error));
      return;
    }
    this.keep(left);
  }

  /**
   * Those of them that may go, and with each the ones that only its own note
   * still knew of: the set of before it when its trial was never over, or one
   * that did not do. Else they stay on the disk for ever.
   */
  private withBehind(rid: readonly string[], n: Note): string[] {
    const trying = this.trying(n);
    const keeps: unknown[] = [
      this.deps.settings.get(DATABASE_NAME_KEY),
      n.prev?.name,
      trying?.from,
      trying?.drop,
      n.said?.failed,
    ];
    const { disk } = this.deps;
    const all: string[] = [];
    const queue: unknown[] = [...rid];
    for (const name of queue) {
      if (!isDatabaseName(name) || keeps.includes(name) || all.includes(name))
        continue;
      all.push(name);
      const file = fileOf(name);
      if (disk?.has(file) !== true) continue;
      try {
        const its = disk.open(file, db => noteOf(db.get(RESTORE_META)), true);
        queue.push(
          its.prev?.name,
          its.use?.from,
          its.use?.drop,
          its.said?.failed,
          ...(its.rid ?? [])
        );
      } catch (error) {
        this.deps.error('An older set is not read:', describeError(error));
      }
    }
    return all;
  }

  // ---------------------------------------------------------------- [S] may it

  steers(): BackupView['steers'] {
    const { settings, storage, holds } = this.deps;
    if (readEmsMode(settings.get(EMS_MODE_KEY)) === 'live') return 'live';
    const db = storage();
    const owed =
      (db?.getMeta(LIVE_DUE_META) || db?.getMeta(GROUP_RESTORE_META) || '') !==
      '';
    return holds() || owed ? 'owed' : null;
  }

  /**
   * Throws while Homey has not told the numbers of the devices once: a back-up
   * without them could not be put back on devices that were added again.
   */
  own(): OwnDevice[] {
    const { own } = this.deps;
    const list = own.list();
    if (!own.known() && own.any()) {
      throw new Error('Homey has not said yet which devices there are');
    }
    return list;
  }

  // ------------------------------------------------------- the next start

  ready(r: Ready): number {
    const untilMs = this.deps.now() + READY_MS;
    this.save({
      ...withSaid(this.current(), null),
      wait: { ...r, k: 'take', step: 'ready', untilMs },
    });
    this.sweep();
    return untilMs;
  }

  undo(): number | null {
    const n = this.current();
    if (this.previous(n) === null || this.steers() !== null) return null;
    const untilMs = this.deps.now() + READY_MS;
    this.save({ ...n, wait: { k: 'undo', step: 'ready', untilMs } });
    return untilMs;
  }

  drop(late: boolean): void {
    const n = this.current();
    const { wait } = n;
    // Once a start began with it only a start can end it: of the settings some
    // may be changed already.
    if (wait?.step !== 'ready') return;
    if (wait.k === 'take') this.deps.disk?.remove(wait.work);
    const atMs = this.deps.now();
    this.keep(
      late
        ? {
            ...withSaid(n, { did: 'expired', of: wait.k, atMs, why: 'late' }),
            wait: null,
          }
        : { ...n, wait: null }
    );
  }

  forget(): void {
    const n = this.current();
    if (n.prev === null || this.trying(n) !== null) return;
    if (n.wait?.k === 'undo') return; // the next start goes there
    const { name } = n.prev;
    this.keep({
      ...n,
      prev: null,
      // Its settings are of no use any more; what is left of the list is.
      ...(n.use?.after
        ? {
            use: { ...n.use, after: { ...n.use.after, set: {}, unset: [] } },
          }
        : {}),
      rid: [...(n.rid ?? []), name],
    });
    this.sweep();
  }

  // --------------------------------------------------------------- the trial

  /** This database came out of a change and is not sure yet. */
  private trying(n: Note): Use | null {
    return n.use !== null && n.use.step !== 'done' ? n.use : null;
  }

  private trial(use: Use): NonNullable<BackupResult['trial']> {
    const step = this.stepNow();
    const from = this.began();
    const ten = from + TRIAL_MS;
    if (use.step === 'done') return { step: 'done', untilMs: ten };
    if (step === 'late') return { step, untilMs: from + LATE_AFTER_MS };
    // Done is what stands in the note: until then it is busy.
    const more = this.clock() < ten ? ten : from + LATE_AFTER_MS;
    return { step: 'busy', untilMs: more };
  }

  /** How it goes now, counted from this start of the app. */
  private stepNow(): ReturnType<typeof trialStep> {
    const seen: TrialSeen = {
      ...this.deps.runs(),
      nowMs: this.clock(),
      sqlite: this.deps.storage()?.layer === 1,
    };
    return trialStep(this.began(), seen);
  }

  /**
   * One look further: the settings are the user's after a minute; the trial is
   * over when it went well. From there on nothing goes back by itself.
   */
  private look(): void {
    let n = this.current();
    const { back, ...rest } = n;
    if (this.minutes * MINUTE >= SETTLED_MS) {
      const use =
        n.use?.step === 'trial' && n.use.settled !== true
          ? { ...n.use, settled: true }
          : n.use;
      if (back !== undefined || use !== n.use)
        this.keep((n = { ...rest, use }));
    }
    const { use } = n;
    if (use?.step !== 'trial' || this.stepNow() !== 'done') return;
    try {
      // First the other one: it may not change over to this one again.
      this.release(fileOf(use.from));
      const { drop } = use;
      this.save({
        ...n,
        use: { ...use, step: 'done', settled: true, drop: null },
        ...(drop === null ? {} : { rid: [...(n.rid ?? []), drop] }),
      });
    } catch (error) {
      this.deps.error('The trial is not over yet:', describeError(error));
      return;
    }
    this.sweep();
  }

  /** Nothing waits in that set any more. Throws when that is not sure. */
  private release(file: string): void {
    const { disk } = this.deps;
    if (!disk?.has(file)) return;
    try {
      disk.open(file, db => {
        const its = noteOf(db.get(RESTORE_META));
        const free: Note = { ...its, wait: null, prev: null };
        db.set(RESTORE_META, JSON.stringify(free));
      });
    } catch (error) {
      // A damaged one cannot change over either; waiting for it kept Live shut
      // for good.
      if (troubleOf(error, () => disk.free()) !== 'broken') throw error;
      this.deps.error('The set of before is damaged:', describeError(error));
    }
  }

  /**
   * [S] Live has to wait for the end of the trial: when the app falls over it
   * goes back by itself, and the battery would go on with an order nobody
   * watches. For `app.liveNeeds()`, so it holds for the page, a flow and all.
   */
  needs(): LiveNeed[] {
    const { did, lang, storage } = this.deps;
    this.look();
    const use = this.trying(this.current());
    if (use !== null) {
      const { step, untilMs } = this.trial(use);
      const hm = this.stamp(untilMs).slice(11);
      return [trialNeed(step === 'late' ? null : hm, lang())];
    }
    // Changed over, and the database is not there to say how it goes.
    return (did === 'changed' || did === 'trial') && storage()?.layer !== 1
      ? [trialNeed(null, lang())]
      : [];
  }

  // --------------------------------------------------------- what the page sees

  /** "2027-03-15 14:02", on the clock of Homey. */
  private stamp(ms: number): string {
    return localTimestamp(Math.floor(ms / 1000), this.deps.zone())
      .slice(0, 16)
      .replace('T', ' ');
  }

  private previous(n: Note): BackupPrevious | null {
    if (n.prev === null) return null;
    const { name, kind, atMs, span } = n.prev;
    const size = this.deps.disk?.size(fileOf(name));
    if (!size) return null;
    return { kind, at: this.stamp(atMs), span, size };
  }

  private result(n: Note): BackupResult | null {
    const { said, use } = n;
    if (said !== null) {
      const { did, of, atMs, to } = said;
      return {
        did,
        of,
        atMs,
        ...(to === undefined
          ? {}
          : { to: { at: this.stamp(to.atMs), kind: to.kind } }),
        todo: did === 'undone' ? this.todo(n) : [],
      };
    }
    if (use === null || use.read === true) return null;
    return {
      did: 'changed',
      of: 'take',
      atMs: use.atMs,
      trial: this.trial(use),
      settings: use.choice,
      facts: use.facts,
      todo: this.todo(n),
    };
  }

  /** For the sheet: Homey is asked beside it which devices there are. */
  view(): ReturnType<ChangeSide['view']> {
    this.deps.own.list();
    return this.stand();
  }

  private stand(): ReturnType<ChangeSide['view']> {
    this.look();
    const n = this.current();
    return {
      waiting:
        n.wait === null
          ? null
          : {
              kind: n.wait.k,
              // Once begun the next start finishes it, whatever the clock says.
              untilMs:
                n.wait.step === 'ready'
                  ? n.wait.untilMs
                  : Math.max(n.wait.untilMs, this.began() + READY_MS),
            },
      result: this.result(n),
      previous: this.previous(n),
    };
  }

  line(): BackupLine | null {
    const { waiting, result } = this.stand();
    if (waiting !== null) {
      return { k: 'restart', of: waiting.kind, untilMs: waiting.untilMs };
    }
    if (result === null) return null;
    const { did, of, to, todo } = result;
    if (did === 'failed') return { k: did };
    if (did === 'expired' || did === 'refused' || did === 'no_room') {
      return { k: did, of };
    }
    const use = this.trying(this.current());
    if (use !== null && this.trial(use).step === 'late') return { k: 'late' };
    const n = openOf(todo);
    // "Your back-up is back": not after going to the set without it.
    if (n === 0 || to?.kind === 'before') return null;
    // 0.7.4: "1 thing left to do" said nothing when that one is Live.
    const live = todo.find(x => x.k === 'live');
    return n === 1 && live?.k === 'live'
      ? { k: 'todo', n, live: live.fromMs }
      : { k: 'todo', n };
  }

  // ------------------------------------------------------------- "Doe dit nog"

  private nameOf(id: string): string {
    const signals = this.deps.storage()?.listSignals();
    return signals?.find(s => s.deviceId === id)?.deviceName ?? id;
  }

  private todo(n: Note): BackupTodo[] {
    const { settings, storage, zone, now, core, own, gone } = this.deps;
    const nowMs = now();
    const { use, said } = n;
    const db = storage();
    const steers = this.steers();
    const trial = use === null ? null : this.trial(use);
    const live = use === null ? this.liveThere(n) : use.live;
    const here = own.list();
    const then = own.known() ? (use?.own ?? []) : [];
    const ids = new Map(use?.ids);
    const nowOf = (o: OwnDevice): OwnDevice | undefined =>
      here.find(d => d.id === (ids.get(o.id) ?? o.id));
    const aliases = readDeviceAliases(db?.getMeta(DEVICE_ALIASES_META));
    const replaced = (o: OwnDevice): boolean =>
      [o.id, ids.get(o.id) ?? o.id].some(id => aliases[id] !== undefined);
    const { devices } = readSelection(settings.get(SELECTION_KEY));
    const facts: TodoFacts = {
      batteries:
        steers !== null || this.deps.other()
          ? null
          : own.batteries().map(b => {
              const { tile, record, addedMs } = batteryNow(b, settings);
              return batteryOn(tile, record, addedMs);
            }),
      powers: then.flatMap(o => {
        const is = nowOf(o)?.powers;
        return o.powers === undefined || is === undefined
          ? []
          : [{ name: nowOf(o)!.name, was: o.powers, is }];
      }),
      sets: then.flatMap(o => {
        const is = nowOf(o);
        const was = Object.entries(o.sets ?? {}).filter(
          ([k, x]) =>
            is?.sets !== undefined &&
            is.sets[k] !== x &&
            !unchosen(o.kind, k, x)
        );
        return was.length === 0 ? [] : [{ name: is!.name, was }];
      }),
      missing: then
        .filter(o => nowOf(o) === undefined && !replaced(o))
        .map(o => o.name),
      hidden: gone().flatMap(d => (d.hidden === true ? [d.name] : [])),
      gone: gone().flatMap(d => (d.hidden === true ? [] : [d.name])),
      unrecorded: (use?.after?.unrecorded ?? [])
        .filter(id => devices[id] === undefined)
        .map(id => this.nameOf(id)),
      intervene:
        use?.intervene === true &&
        !readGroupSettings(settings.get(GROUP_KEY)).intervene,
      planned:
        (said?.awayUntilMs ?? 0) > nowMs
          ? { names: [], night: false, away: true }
          : plannedNow(use?.ends ?? null, nowMs, id => this.nameOf(id)),
      counting:
        db === null
          ? 0
          : core.daysLeft(
              db,
              localTimestamp(Math.floor(nowMs / 1000), zone()).slice(0, 10)
            ),
      live:
        live && steers !== 'live' && trial?.step !== 'late'
          ? { fromMs: trial?.step === 'busy' ? trial.untilMs : null }
          : null,
      off: new Set([...(use?.off ?? []), ...(n.off ?? [])]),
    };
    return todoOf(facts);
  }

  done(k: BackupTodo['k']): void {
    // What the app sees for itself, and what goes by itself, is no answer.
    if (k === 'battery' || k === 'counting') return;
    const n = this.current();
    if (this.result(n) === null) return;
    const add = (off: Array<BackupTodo['k']> = []): Array<BackupTodo['k']> => [
      ...new Set([...off, k]),
    ];
    this.keep(
      n.use === null
        ? { ...n, off: add(n.off) }
        : { ...n, use: { ...n.use, off: add(n.use.off) } }
    );
  }

  seen(): void {
    const n = this.current();
    const result = this.result(n);
    if (result === null) return;
    const { did, todo } = result;
    if (did === 'changed' || did === 'undone') {
      // Never gone before it was read, nor with something left to do.
      if (openOf(todo) > 0 || this.trying(n) !== null) return;
    }
    const next = withSaid(n, null);
    this.keep(
      next.use === null || (did !== 'changed' && did !== 'undone')
        ? next
        : { ...next, use: { ...next.use, read: true } }
    );
    this.sweep();
  }

  // ------------------------------------------------------- the two buttons [S]

  /** One order for each battery that does not regulate itself. */
  self(): Promise<boolean> {
    this.giving ??= this.giveSelf().finally(() => (this.giving = null));
    return this.giving;
  }

  private async giveSelf(): Promise<boolean> {
    const { own, settings, error } = this.deps;
    if (this.steers() !== null || this.deps.other()) return false;
    const mode = readSelfMode(settings.get(SELF_MODE_KEY));
    let ok = true;
    for (const b of own.batteries()) {
      const { tile, record, addedMs } = batteryNow(b, settings);
      if (batteryOn(tile, record, addedMs).on === 'self') continue;
      try {
        ok = (await b.applyLiveCommand({ kind: 'self', mode })).ok && ok;
      } catch (e) {
        error('The battery is not on its own:', describeError(e));
        ok = false;
      }
    }
    return ok;
  }

  /** The powers of then in the settings of the battery; no order. */
  async limits(): Promise<boolean> {
    const { use } = this.current();
    if (use === null || this.steers() !== null) return false;
    const { own, error } = this.deps;
    const ids = new Map(use.ids);
    let ok = true;
    for (const { id, powers } of use.own) {
      const b = own.battery(ids.get(id) ?? id);
      if (powers === undefined || b === null) continue;
      try {
        await b.setPowers(powers);
        const is = own.powers(b);
        ok &&=
          is.chargeW === powers.chargeW && is.dischargeW === powers.dischargeW;
      } catch (e) {
        error('The powers of the battery are not set:', describeError(e));
        ok = false;
      }
    }
    return ok;
  }

  // -------------------------------------------------------------- the messages

  private tell(kind: MessageKind, text: string): void {
    void this.deps
      .message(kind, text)
      .catch(e => this.deps.error('Message failed:', describeError(e)));
  }

  /** How a change ended: once, also when the app stops just then. */
  private tellSaid(): void {
    const n = this.current();
    const { said } = n;
    if (said === null || said.told === true) return;
    this.keep({ ...n, said: { ...said, told: true } });
    const lang = this.deps.lang();
    const { did, of, to } = said;
    if (did === 'failed') this.tell('problem', notDoneText({ k: did }, lang));
    else if (did !== 'undone')
      this.tell('start', notDoneText({ k: did, of }, lang));
    else {
      const day = dayWords(this.stamp(to!.atMs).slice(0, 10), lang);
      this.tell('start', undoneText(day, lang, said.fuse));
    }
  }

  /** After the first run of the plan: the back-up is back. And: no plan. */
  private tellUse(): void {
    const n = this.current();
    const { use } = n;
    if (use === null) return;
    const lang = this.deps.lang();
    const ran = (this.deps.runs().ranMs ?? 0) > this.began();
    if (use.told !== true && n.said === null && ran) {
      this.keep({ ...n, use: { ...use, told: true } });
      this.tell('start', changedText(openOf(this.todo(n)), lang, use.fuse));
    } else if (use.lateTold !== true && this.trial(use).step === 'late') {
      this.keep({ ...n, use: { ...use, lateTold: true } });
      this.tell('problem', lateText(lang));
    }
  }

  /**
   * [S] A battery that was just added and goes on with an order of before: its
   * tile is empty, and nothing on the page says it. One message per battery.
   */
  private async tellOrder(): Promise<void> {
    const { own, settings, lang } = this.deps;
    for (const b of own.batteries()) {
      // First what costs nothing: for most batteries it ends here.
      if (!own.untold(b)) continue;
      const { tile, record, addedMs } = batteryNow(b, settings);
      if ((tile.mode ?? '') !== '' || this.steers() !== null) continue;
      if (this.deps.other()) continue;
      const is = batteryOn(tile, record, addedMs);
      if (is.on !== 'fixed') continue;
      await own.told(b);
      this.tell('problem', orderAloneText(is.watts, lang()));
    }
  }

  /** The app is up: what the start did. */
  begin(): void {
    try {
      this.tellSaid();
      this.know();
    } catch (error) {
      this.deps.error('The back-up side:', describeError(error));
    }
  }

  /** Only for a list or a result: else Homey is asked nothing more than ever. */
  private know(): void {
    if (!over(this.current()) && !this.deps.own.known()) {
      void this.deps.own.look();
    }
  }

  /** Every minute. Never throws. */
  async minute(): Promise<void> {
    this.minutes += 1;
    this.tickMs = this.deps.now();
    try {
      const n = this.current();
      if (this.unsaved && this.deps.storage()?.layer === 1) {
        this.keep(this.note!);
      }
      this.sweep();
      if (n.wait?.step === 'ready' && this.deps.now() > n.wait.untilMs) {
        this.drop(true);
      }
      this.look();
      this.tellSaid();
      this.tellUse();
      this.know();
      await this.tellOrder();
    } catch (error) {
      this.deps.error('The back-up side:', describeError(error));
    }
  }
}
