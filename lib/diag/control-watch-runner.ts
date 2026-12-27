import type { ContextRow } from '../db/types';
import { describeError } from '../logger';
import type { ControlListReply, Scheduler, SchedulerHandle } from '../session';
import {
  afterRowStored,
  applyControlRead,
  HISTORY_KEY,
  historySource,
  readControlWatch,
  timingOf,
  trimTarget,
  type ControlWatchRecord,
} from './control-history';
import {
  CONTROL_SETTING_FIELDS,
  controlSettingsFrom,
  type ControlSettingsRead,
} from './control-settings';
import {
  AI_TILE,
  nextControlRead,
  type ControlReadPlan,
} from './control-watch';

/**
 * 0.5.2: reads the battery's schedules (its own control settings) by itself,
 * at the times control-watch.ts gives, and keeps them as control-history.ts
 * says. Read only: the one request it ever sends is the session's
 * `readControlList` (`Get: "EnergycontrolparametersList"`), which goes
 * through the session's queue like every poll, over the one connection, one
 * request at a time. Never a Set, never DeviceManagement.
 *
 * Nothing here throws to its caller; a failure is logged and the next read
 * is planned as usual.
 *
 * 0.6.1: how often follows the battery tile (`tile`, control-watch.ts
 * `readCadence`), and the read of the diagnostics button comes in through
 * `ingest`, so a schedule seen there is kept like one the watch read. That
 * read was already made by the button: nothing extra is sent.
 */

/** What the watch uses of the battery session (AeccSession has it). */
export interface WatchSession {
  readControlList(names: readonly string[]): Promise<ControlListReply | null>;
  readonly snapshot: {
    available: boolean;
    lastGoodPollAtMs: number | null;
    // Polls in a row that failed (AeccSession always sets it; absent = 0).
    consecutiveFailedPolls?: number;
  };
}

/** What the watch uses of the database (Storage has it). */
export interface ControlHistoryDb {
  writeContext(rows: ContextRow[]): void;
  trimContext(source: string, key: string, keep: number): number;
}

/** Where the per-battery record lives (DiagStore has it). */
export interface ControlWatchStore {
  controlWatch(key: string): unknown;
  setControlWatch(key: string, record: ControlWatchRecord): void;
}

export interface ControlWatchDeps {
  key: string;
  scheduler: Scheduler;
  store: ControlWatchStore;
  // The device's current session, null between leases.
  session: () => WatchSession | null;
  // The open database, null when it is not (yet) open: the change is then
  // written at a later read.
  database: () => ControlHistoryDb | null;
  timeZone: () => string;
  // 0.6.1: the battery tile (target_power_mode) now, or null when it has
  // none. Absent: hourly, as before.
  tile?: () => string | null;
  // Whether Live steers (steer mode live): then the tile is the app's own
  // and the read stays hourly. Absent: never.
  liveSteers?: () => boolean;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

// When a planned read could not go out: the next try.
export const RETRY_MS = 60_000;

function isUp(session: WatchSession): boolean {
  const snapshot = session.snapshot;
  return snapshot.available === true && snapshot.lastGoodPollAtMs !== null;
}

// The session stays "available" until five polls in a row failed, but after
// one failed poll the client may be reconnecting (cool-down, new socket).
// A read queued then would dial again itself and hold the queue for a
// connect time-out plus a cool-down: it waits for a good poll instead.
function lastPollGood(session: WatchSession): boolean {
  return (session.snapshot.consecutiveFailedPolls ?? 0) === 0;
}

function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + ' UTC';
}

export class ControlWatch {
  private readonly deps: ControlWatchDeps;
  private record: ControlWatchRecord;
  private timer: SchedulerHandle | null = null;
  private stopped = true;
  private busy = false;
  // Since when the current session is up, and which one: a new session
  // (after a restart, a new address, an outage) counts as a new start.
  private upSinceMs: number | null = null;
  private upSession: WatchSession | null = null;
  // 0.6.1: the tile at the last snapshot (undefined: not looked yet), and
  // when it last switched to Sunpura AI.
  private lastTile: string | null | undefined = undefined;
  private aiSwitchAtMs: number | null = null;
  private lastSteers = false;
  // A button read that came while a read of the watch was in flight.
  private pending: { read: ControlSettingsRead; waitMs: number } | null = null;

  constructor(deps: ControlWatchDeps) {
    this.deps = deps;
    this.record = readControlWatch(null);
  }

  /** The record as the watch holds it now (tests, diagnostics). */
  get current(): ControlWatchRecord {
    return structuredClone(this.record);
  }

  start(): void {
    this.stopped = false;
    try {
      this.record = readControlWatch(
        this.deps.store.controlWatch(this.deps.key)
      );
    } catch (error) {
      this.deps.error('Schedule watch: no stored state:', describeError(error));
    }
    this.observe();
  }

  /** On app stop and device deletion: no timer, no write after this. */
  stop(): void {
    this.stopped = true;
    this.markDown();
  }

  /**
   * On every session snapshot: whether the session is up. A session that
   * comes up plans the first read; one that goes down cancels the plan.
   */
  observe(): void {
    if (this.stopped) return;
    try {
      const tileChanged = this.lookAtTile();
      const session = this.deps.session();
      if (session === null || !isUp(session)) {
        this.markDown();
        return;
      }
      if (this.upSinceMs !== null && this.upSession === session) {
        // Another tile, another plan (not while a read is in flight: the
        // read plans the next one itself).
        if (tileChanged && !this.busy) this.schedule();
        return;
      }
      this.upSinceMs = this.deps.scheduler.now();
      this.upSession = session;
      this.schedule();
    } catch (error) {
      this.deps.error('Schedule watch failed:', describeError(error));
    }
  }

  /**
   * 0.6.1: a read made elsewhere (the diagnostics button, same request,
   * already masked) into the history, as if the watch had read it. Only a
   * read with an answer: a button press without one says nothing about the
   * schedule and must not push the watch into its six-hour pause. While a
   * read of the watch is in flight it waits for that one; a read older
   * than the last one kept is dropped (the watch has newer). Never throws.
   */
  ingest(read: ControlSettingsRead, waitMs: number): void {
    if (this.stopped || read.status === 'no_answer') return;
    if (this.busy) {
      this.pending = { read, waitMs };
      return;
    }
    try {
      if (this.apply(read, waitMs, 'button') !== null) this.schedule();
    } catch (error) {
      this.deps.error('Schedule watch failed:', describeError(error));
    }
  }

  /**
   * One read now, outside the plan (tests). Returns the record after it, or
   * null when no read was sent (stopped, no session, a read in flight).
   */
  async readNow(): Promise<ControlWatchRecord | null> {
    if (this.stopped || this.busy) return null;
    const session = this.deps.session();
    if (session === null) return null;
    this.busy = true;
    try {
      return await this.read(session);
    } catch (error) {
      this.deps.error('Schedule watch failed:', describeError(error));
      return null;
    } finally {
      this.busy = false;
      this.takePending();
    }
  }

  // A button read that waited for the watch's own read. The caller
  // (fire) plans the next read after this.
  private takePending(): void {
    const pending = this.pending;
    this.pending = null;
    if (pending === null || this.stopped) return;
    try {
      this.apply(pending.read, pending.waitMs, 'button');
    } catch (error) {
      this.deps.error('Schedule watch failed:', describeError(error));
    }
  }

  // The tile now; true when it (or whether Live steers) differs from the
  // last snapshot. A switch to Sunpura AI is noted (not the first look: that
  // is no switch), but not while Live steers: then the app set it itself.
  private lookAtTile(): boolean {
    const steers = this.steers();
    const steersChanged = steers !== this.lastSteers;
    this.lastSteers = steers;
    const getter = this.deps.tile;
    if (getter === undefined) return steersChanged;
    let tile: string | null;
    try {
      const value = getter();
      tile = typeof value === 'string' ? value : null;
    } catch {
      tile = null;
    }
    const before = this.lastTile;
    this.lastTile = tile;
    if (before === undefined || before === tile) return steersChanged;
    if (steers) return steersChanged;
    if (tile === AI_TILE) this.aiSwitchAtMs = this.deps.scheduler.now();
    return true;
  }

  private steers(): boolean {
    try {
      return this.deps.liveSteers?.() === true;
    } catch {
      return false;
    }
  }

  private planNext(record: ControlWatchRecord): ControlReadPlan | null {
    return nextControlRead(
      timingOf(record),
      this.upSinceMs,
      this.deps.scheduler.now(),
      this.deps.timeZone(),
      {
        tile: this.deps.tile === undefined ? undefined : this.lastTile,
        aiSwitchAtMs: this.aiSwitchAtMs,
        liveSteers: this.lastSteers,
      }
    );
  }

  private async read(
    session: WatchSession
  ): Promise<ControlWatchRecord | null> {
    const { scheduler } = this.deps;
    const startMs = scheduler.now();
    let reply: ControlListReply | null = null;
    let failure: string | null = null;
    try {
      reply = await session.readControlList(CONTROL_SETTING_FIELDS);
    } catch (error) {
      failure = `read failed: ${describeError(error)}`;
    }
    const waitMs = Math.max(0, scheduler.now() - startMs);
    // Deleted or stopping meanwhile: nothing is written any more.
    if (this.stopped) return null;

    const read = controlSettingsFrom(
      reply,
      new Date(startMs).toISOString(),
      failure
    );
    return this.apply(read, waitMs, 'watch');
  }

  /**
   * One read into the record, the database and the store, with the next
   * plan. Null when it was dropped: a read older than the last one kept.
   */
  private apply(
    read: ControlSettingsRead,
    rawWaitMs: number,
    by: 'watch' | 'button'
  ): ControlWatchRecord | null {
    const key = this.deps.key;
    const startMs = Date.parse(read.at);
    if (!Number.isFinite(startMs)) return null;
    const lastMs = timingOf(this.record).lastAttemptMs;
    if (by === 'button' && lastMs !== null && startMs < lastMs) return null;
    const waitMs = Math.max(0, Math.round(rawWaitMs));
    const applied = applyControlRead(this.record, read, key, {
      startMs,
      waitMs,
    });
    let record = applied.record;
    if (applied.row !== null && applied.sig !== null) {
      record = this.storeRow(record, applied.row, applied.sig);
    }
    const plan = this.planNext(record);
    record = {
      ...record,
      // A button read while no plan is known keeps the plan it had.
      nextAt:
        plan !== null
          ? new Date(plan.atMs).toISOString()
          : by === 'button'
            ? record.nextAt
            : null,
    };
    this.record = record;
    try {
      this.deps.store.setControlWatch(key, record);
    } catch (error) {
      this.deps.error(
        'Schedule watch: could not keep its state:',
        describeError(error)
      );
    }

    // Log lines without any value: a change, or no answer.
    if (record.lastStatus === 'no_answer') {
      this.deps.log(
        `battery schedule: no answer after ${waitMs} ms (${record.noAnswerStreak} in a row)` +
          (plan === null ? '' : `, next try ${clock(plan.atMs)}`)
      );
    } else if (applied.change !== null) {
      const n = applied.change.changed.length + applied.change.more;
      const via = by === 'button' ? ' (diagnostics button)' : '';
      this.deps.log(
        applied.change.first
          ? `battery schedule: first read${via}, answer in ${waitMs} ms`
          : `battery schedule changed (${n} field(s))${via}, answer in ${waitMs} ms`
      );
    }
    return record;
  }

  // The change into the database, then the trim. A database that is not
  // open or fails leaves dbSig as it was: the next read writes the row.
  private storeRow(
    record: ControlWatchRecord,
    row: ContextRow,
    sig: string
  ): ControlWatchRecord {
    const db = this.deps.database();
    if (db === null) return record;
    try {
      db.writeContext([row]);
    } catch (error) {
      this.deps.error(
        'Schedule watch: could not store the change:',
        describeError(error)
      );
      return record;
    }
    const rows = record.dbRows === null ? null : record.dbRows + 1;
    const target = trimTarget(rows);
    if (target === null) return afterRowStored(record, sig, rows);
    try {
      const left = db.trimContext(
        historySource(this.deps.key),
        HISTORY_KEY,
        target
      );
      return afterRowStored(record, sig, left);
    } catch (error) {
      this.deps.error(
        'Schedule watch: could not trim the history:',
        describeError(error)
      );
      return afterRowStored(record, sig, null);
    }
  }

  private schedule(): void {
    this.clearTimer();
    if (this.stopped || this.upSinceMs === null) return;
    const now = this.deps.scheduler.now();
    const plan = this.planNext(this.record);
    if (plan === null) return;
    this.timer = this.deps.scheduler.setTimeout(
      () => {
        this.timer = null;
        void this.fire();
      },
      Math.max(0, plan.atMs - now)
    );
  }

  private async fire(): Promise<void> {
    if (this.stopped) return;
    const session = this.deps.session();
    if (session === null || session !== this.upSession || !isUp(session)) {
      // Down, or another session: observe() plans anew once it is up.
      this.markDown();
      return;
    }
    if (!lastPollGood(session)) {
      // Polls are failing (the link may be reconnecting): not now, the
      // plan stays; try again after the next good poll.
      this.retryLater();
      return;
    }
    const before = this.record.lastAttemptAt;
    await this.readNow();
    if (this.stopped) return;
    if (this.record.lastAttemptAt === before) {
      // No read went out (one in flight, or a failure before it was
      // noted): the plan has not moved, so try again in a while rather
      // than at once.
      this.retryLater();
      return;
    }
    this.schedule();
  }

  private retryLater(): void {
    this.clearTimer();
    this.timer = this.deps.scheduler.setTimeout(() => {
      this.timer = null;
      void this.fire();
    }, RETRY_MS);
  }

  private markDown(): void {
    this.upSinceMs = null;
    this.upSession = null;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.deps.scheduler.clearTimeout(this.timer);
    this.timer = null;
  }
}
