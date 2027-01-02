import { statfsSync } from 'node:fs';
import type { SettingsLike } from '../diag/diag-store';
import type { ValueChange } from '../diag/register-watch';
import { memProbe, type MemStep } from '../diag/mem-probe';
import type { MemoryReading, SqliteLoad } from '../diag/self-test';
import {
  hasSqliteFile,
  isDatabaseName,
  newDatabaseName,
  openStorage,
  type LayerAttempt,
} from '../db/open-storage';
import { LAYER_HOME_KEY, layerHome, type LayerMoved } from '../db/layer-home';
import {
  DAY_S,
  localDate,
  localDateStart,
  localDayStart,
  quarterStart,
  toEpochS,
} from '../db/time';
import {
  dailyBalance,
  withFlow,
  type BalanceDay,
} from '../roles/battery-balance';
import {
  fillDays,
  keptDates,
  keptDays,
  sumPeriods,
  type BalancePeriod,
} from '../roles/battery-periods';
import type { EventRow, SignalRow, Storage, StorageStats } from '../db/types';
import { describeError } from '../logger';
import { readWeekStart, WEEK_START_KEY } from '../week';
import type { Scheduler } from '../session';
import {
  deviceOptions,
  parseDevice,
  parseDevices,
  parseZones,
  type DeviceOption,
} from '../webapi/devices';
import { DeviceSight } from '../webapi/device-sight';
import {
  isDeviceGone,
  isDeviceHidden,
  type HomeyWebApi,
} from '../webapi/homey-web-api';
import { exportCsv, type ExportQuery, type ExportResult } from './export';
import {
  Recorder,
  type InternalSample,
  type LastValue,
  type MinuteReport,
  type RecorderErrorEntry,
} from './recorder';
import {
  DATABASE_NAME_KEY,
  ENABLED_KEY,
  RETENTION_KEY,
  SELECTION_KEY,
  isDeviceId,
  readSelection,
  selectionSize,
} from './selection';
import { RENAMED_CAPABILITIES } from '../homey/capability-rename';
import {
  hasRecordableCapability,
  type DeviceSnapshot,
} from '../webapi/devices';
import { signalKey } from '../db/merge';
import {
  bothMeasured,
  capabilityOn,
  cutOf,
  devicesWithRenamed,
  findOrphans,
  mergeDevice,
  mergeRenamedOnDevice,
  selectionAfterMerge,
  signalMoves,
  stopOf,
  type MergeSummary,
  type OrphanDevice,
} from './merge-devices';
import {
  GateBusy,
  openJournal,
  readJournal,
  REPLACE_META,
  resumeReplace,
  runReplace,
  settingSet,
  type ReplaceJournal,
} from './replace';
import {
  checkReplace,
  DEVICE_ALIASES_META,
  DEVICE_MERGES_META_KEY,
  devicesWithTask,
  kindOf,
  mergesAfter,
  readDeviceAliases,
  replaceCandidates,
  REPLACE_SETTINGS,
  rolesOf,
  SEEN_META,
  SILENT_MS,
  targetOf,
  tookOver,
  type Candidate as ReplaceCandidate,
  type ReplaceCheck,
  type ReplaceInput,
  type ReplaceTask,
} from '../ems/device-replace';
import { readSeen, type ReplaceHint } from '../ems/stale-devices';
import type { ApplianceRole } from '../ems/appliances';
import {
  ROLES_KEY,
  ROLE_DEFS,
  BATTERY_METER,
  applyRoles,
  batteriesOf,
  candidates,
  readCurrent,
  readRoles,
  suggestRoles,
  withRoles,
  type Candidate,
  type RoleHistoryEntry,
  type RoleRef,
  type Roles,
  fitOf,
} from '../roles/roles';
import { SunOnBattery } from '../roles/house-side';
import { parsePlanes, SOLAR_PLANES_KEY } from '../solar/planes';
import type { RecorderBrief } from '../view/app-faults';
import {
  InsightsBackfill,
  type BackfillStatus,
  type DeviceMerge,
} from './backfill';
import { recentEvents } from './recent-events';
import { clampRetentionDays, META, Summarizer } from './summarizer';
import type { CellPower } from './cell-power';
import {
  EFF_BACK_DAYS,
  EFF_FILL_DAYS,
  effBatteries,
  efficiencyView,
  fillEffDays,
  keptEffDays,
  type EfficiencyView,
  type EffPlan,
} from '../ems/battery-efficiency';
import {
  PLAN_SETTINGS_KEY,
  plannerConfig,
  readPlanSettings,
} from '../ems/plan-settings';
import { APPLIANCES_KEY, readApplianceSettings } from '../ems/appliances';
import { GROUP_KEY, readGroupSettings } from '../ems/group-guard';
import { LampReader, LAMPS_KEY } from '../ems/lamps';
import { useContext, valueUse, type ValueUse } from '../webapi/value-use';
import { readLastFull, type LastFull } from '../roles/battery-full';

/**
 * The database and the recorder as one service for the app: opens the
 * storage (layer 1 or 3), starts the minute recorder, summarises, prunes,
 * and answers the settings page (status, device list, export).
 *
 * Free of the Homey SDK like the rest of lib/: app.ts passes in what it
 * needs. Every step is caught on its own (on Homey, assume
 * nothing), and a failure shows on the Data page and in the event table.
 */

// Rough size of one raw row in SQLite (~30 signals ≈ 1.3 MB a
// day). The Data page compares the measured growth with this.
export const ESTIMATED_BYTES_PER_RAW_ROW = 30;
// Measured in the lab with the numbers of 01-12 (SQLite 3.x):
// a raw row ≈ 24 B, a quarter or hour row ≈ 74 B, indexes included.
export const RAW_BYTES_PER_ROW = 24;
export const SUMMARY_BYTES_PER_ROW = 74;
// Per value per day: 96 quarters, 24 hours, 1 day.
export const SUMMARY_ROWS_PER_SIGNAL_PER_DAY = 121;
// Before anything is measured: share of minutes in which a value changed,
// measured on the first day (01-12: 17 %), plus the quarter heartbeat.
export const FALLBACK_RAW_ROWS_PER_SIGNAL_PER_DAY = Math.round(1440 * 0.17);

export interface BatteryBalance {
  batteryId: string;
  name: string;
  meterName: string;
  days: BalanceDay[];
  /** 0.3.7: per week, month and year. */
  periods: BalancePeriod[];
  /** 0.4.27: the efficiency from full to full. */
  eff: EfficiencyView;
  /** 0.5.5 (the maker, 18-12): when its charge was last 99 % or more. */
  lastFull?: LastFull | null;
}

/**
 * What the Record tab needs to estimate the storage for a choice of
 * values and a retention (0.2.5): per value, measured where possible.
 */
export interface StorageEstimate {
  // Raw rows per value per day: measured since the start (null before a
  // quarter of an hour), else the fallback.
  rawRowsPerSignalPerDay: number;
  measured: boolean;
  rawBytesPerRow: number;
  summaryRowsPerSignalPerDay: number;
  summaryBytesPerRow: number;
  // Free and total space where the database lives; null when unknown.
  freeBytes: number | null;
  totalBytes: number | null;
}

export interface DiskSpace {
  free: number;
  total: number;
}

/** Free space of the file system `dir` is on (node:fs statfs). */
export function diskSpaceOf(dir: string): DiskSpace | null {
  try {
    const st = statfsSync(dir);
    return { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  } catch {
    return null;
  }
}
export const STATS_TTL_MS = 5 * 60_000;
export const MAX_LAST_VALUES = 1000;
// Minutes the start-up rename keeps trying while a device is not ready.
export const RENAME_ATTEMPTS = 10;
// Device merges done on the Record tab (0.2.5; earlier ones are read
// from the merge events).
export { DEVICE_MERGES_META_KEY };

/** 0.6.4: a device that took the place of another. */
export interface Replaced {
  from: string;
  to: string;
  toName: string;
  /** What the new one measures now (W), or null. */
  w: number | null;
  /** The settings that changed. */
  settings: readonly string[];
  /** The tasks that moved: role, and "<device>/<value>" before and after. */
  tasks: ReadonlyArray<{ role: string; before: string; after: string }>;
}

/** 0.6.4: what a replacement needs of the plan service. */
export interface ReplaceHost {
  /** Runs `work` while no run, check or write is going on. */
  betweenRuns<T>(work: () => T, before?: () => Promise<void>): Promise<T>;
  deviceReplaced(r: Replaced): void;
  applianceNow(id: string): { role: ApplianceRole; runs: number } | null;
  replaceHints(): readonly ReplaceHint[];
  /** 0.7.8: since when Homey cannot reach this device (epoch ms), or null. */
  awaySince(id: string): number | null;
}

/** The answer of the two routes of "Vervangen door…". */
export interface ReplaceAnswer extends Partial<ReplaceCheck> {
  ok: boolean;
  /** Without a new device: which ones it could be. */
  candidates?: ReplaceCandidate[];
  /**
   * After "Ja, vervangen": `done`, `part` (the rest at the next start),
   * `none` (nothing changed), `changed` (look again: it is not what was
   * confirmed), `waiting` (the app was busy for too long).
   */
  state?: 'done' | 'part' | 'none' | 'changed' | 'waiting';
  error?: string | null;
  /** Homey still has the old device: the app hides it from here on. */
  paired?: boolean;
}

export interface RecorderServiceDeps {
  userdataDir: string;
  settings: () => SettingsLike;
  webApi: () => HomeyWebApi;
  scheduler: Scheduler;
  timeZone: () => string;
  memory: () => MemoryReading | null;
  /** 0.4.11: the tasks that raised the memory peak, for tab Systeem. */
  memSteps?: () => MemStep[];
  /** 0.4.27: power into and out of the cells, as the battery says. */
  cells?: () => CellPower;
  /** 0.7.2: what the app itself knows of a device (`roles/house-side.ts`). */
  ownValues?: (device: DeviceSnapshot) => DeviceSnapshot;
  loadSqlite?: () => SqliteLoad;
  // Free space where the database lives; defaults to statfs on userdata.
  diskSpace?: () => DiskSpace | null;
  /** 0.4.27: history from Insights was added to the database. */
  historyAdded?: () => void;
  /** 0.6.4: the plan service, for replacing a plug it reads. */
  replaceHost?: () => ReplaceHost | null;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface WebApiStatus {
  ok: boolean | null;
  error: string | null;
  devices: number | null;
  localUrl: string | null;
  checkedAt: number | null;
}

export interface StartReport {
  layer: 1 | 3 | null;
  location: string | null;
  attempts: LayerAttempt[];
  journalMode: string | null;
  error: string | null;
  webApi: WebApiStatus;
}

export interface RecorderStatus {
  startedAt: number | null;
  storage: {
    layer: 1 | 3 | null;
    kind: string | null;
    location: string | null;
    journalMode: string | null;
    attempts: LayerAttempt[];
    error: string | null;
    stats: StorageStats | null;
    statsAt: number | null;
  };
  recorder: {
    enabled: boolean;
    selectedSignals: number;
    selectedDevices: number;
    lastMinute: MinuteReport | null;
    skipped: number;
    rowsWritten: number;
    errors: RecorderErrorEntry[];
  };
  summary: {
    quarterNext: number | null;
    hourNext: number | null;
    dayNext: number | null;
    lastError: string | null;
  };
  retentionDays: number;
  growth: {
    hours: number;
    bytesAtStart: number | null;
    bytesNow: number | null;
    measuredMbPerDay: number | null;
    rowsPerHour: number | null;
    walBytes: number | null;
    rowsAdded: number | null;
    bytesPerRow: number | null;
    estimateMbPerDay: number;
  };
  memory: MemoryReading | null;
  webApi: WebApiStatus;
  lastValues: LastValue[];
  events: EventRow[];
  // Filling in history from Homey Insights (0.2.4); null before start.
  backfill: BackfillStatus | null;
  estimate: StorageEstimate;
  // Per battery with an extra AC meter: the last 7 days (0.2.7).
  balance: BatteryBalance[];
  /** 0.4.11: the tasks that raised the memory peak since the start. */
  memSteps: MemStep[];
}

function maskLocation(location: string | null): string | null {
  if (location === null) return null;
  // The name is what keeps /userdata private: show only its start.
  return location.replace(/^(ems-[0-9a-f]{4})[0-9a-f]{28}/, '$1…');
}

/** A merge that cannot be done, with a reason for the settings page. */
export class MergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MergeError';
  }
}

/** Database size without the write-ahead log, or null before any stats. */
function mainBytes(stats: StorageStats | null): number | null {
  return stats === null ? null : stats.bytes - (stats.walBytes ?? 0);
}

/** Rows in every table together; null when a layer cannot count them. */
function totalRows(stats: StorageStats | null): number | null {
  if (stats === null) return null;
  let total = 0;
  for (const table of Object.values(stats.tables)) {
    if (table.rows === null) return null;
    total += table.rows;
  }
  return total;
}

function withoutKeys(summary: MergeSummary): Omit<MergeSummary, 'keys'> {
  return {
    from: summary.from,
    to: summary.to,
    toName: summary.toName,
    signals: summary.signals,
    raw: summary.raw,
    quarter: summary.quarter,
    hour: summary.hour,
    day: summary.day,
    context: summary.context,
    insights: summary.insights,
    overlaps: summary.overlaps,
  };
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export class RecorderService {
  private readonly deps: RecorderServiceDeps;
  private storage: Storage | null = null;
  private recorder: Recorder | null = null;
  private summarizer: Summarizer | null = null;
  private attempts: LayerAttempt[] = [];
  private journalMode: string | null = null;
  private startError: string | null = null;
  private summaryError: string | null = null;
  private startedAt: number | null = null;
  private stats: StorageStats | null = null;
  private statsAt: number | null = null;
  private bytesAtStart: number | null = null;
  private rowsAtStart: number | null = null;
  /** 0.6.9: the app runs on another layer than its history is in. */
  private moved: LayerMoved | null = null;
  private backfill: InsightsBackfill | null = null;
  // 0.4.27: the ticks changed while a run was busy: one more after it.
  private backfillQueued = false;
  private readonly lamps = new LampReader();
  private renamePending = true;
  private renameAttempts = 0;
  // 0.4.27: the day and meters the efficiency is complete for.
  private effDone: string | null = null;
  private webApiStatus: WebApiStatus = {
    ok: null,
    error: null,
    devices: null,
    localUrl: null,
    checkedAt: null,
  };

  /** 0.7.2: a device that is not in Homey's list: gone, or not shared. */
  readonly sight: DeviceSight;

  constructor(deps: RecorderServiceDeps) {
    this.deps = deps;
    this.sight = new DeviceSight({
      ask: id => this.deps.webApi().getDevice(id),
      now: () => this.deps.scheduler.now(),
    });
  }

  get layer(): 1 | 3 | null {
    return this.storage ? (this.storage.layer as 1 | 3) : null;
  }

  private settingsValue(key: string): unknown {
    try {
      return this.deps.settings().get(key);
    } catch {
      return null;
    }
  }

  private databaseName(): string {
    const current = this.settingsValue(DATABASE_NAME_KEY);
    if (isDatabaseName(current)) return current;
    const name = newDatabaseName();
    this.deps.settings().set(DATABASE_NAME_KEY, name);
    return name;
  }

  /** 0.6.9: whether this is the layer the history is in (`layer-home.ts`). */
  private noteLayer(sqliteBefore: boolean): void {
    const layer = this.layer;
    if (layer === null) return;
    try {
      const stored = this.settingsValue(LAYER_HOME_KEY);
      const { home, moved } = layerHome(stored, {
        layer,
        sqliteBefore,
        nowMs: this.deps.scheduler.now(),
      });
      this.moved = moved;
      if (JSON.stringify(stored) !== JSON.stringify(home)) {
        this.deps.settings().set(LAYER_HOME_KEY, home);
      }
    } catch (error) {
      this.deps.error('Storage layer not noted:', describeError(error));
    }
  }

  private event(kind: string, text: string, data?: unknown): void {
    if (!this.storage) return;
    try {
      this.storage.writeEvent({
        ts: toEpochS(this.deps.scheduler.now()),
        kind,
        text,
        data: data === undefined ? null : JSON.stringify(data),
      });
    } catch (error) {
      this.deps.error('Could not write event:', describeError(error));
    }
  }

  /** 0.4.11: an event from elsewhere in the app (a memory step). */
  noteEvent(kind: string, text: string, data?: unknown): void {
    this.event(kind, text, data);
  }

  async start(appVersion: string | null): Promise<StartReport> {
    this.startedAt = this.deps.scheduler.now();
    let step = 'name';
    try {
      const name = this.databaseName();
      step = 'open';
      // Before it is opened: that makes the file when there is none.
      const sqliteBefore = hasSqliteFile(this.deps.userdataDir, name);
      const opened = await openStorage({
        dir: this.deps.userdataDir,
        name,
        loadSqlite: this.deps.loadSqlite,
        now: () => this.deps.scheduler.now(),
        wait: ms =>
          new Promise<void>(resolve => {
            this.deps.scheduler.setTimeout(() => resolve(), ms);
          }),
      });
      this.storage = opened.storage;
      this.attempts = opened.attempts;
      this.journalMode = opened.journalMode;
      this.noteLayer(sqliteBefore);
      step = 'event';
      this.event(
        'app_start',
        `app ${appVersion ?? '?'} started, storage layer ${opened.storage.layer} (${opened.storage.kind})`,
        { attempts: opened.attempts, journalMode: opened.journalMode }
      );
      // 0.6.4: a replacement a stop cut short, before the first minute and
      // before the first plan.
      step = 'replace';
      this.finishReplace(opened.storage);
      step = 'stats';
      this.refreshStats(true);
      this.bytesAtStart = mainBytes(this.stats);
      this.rowsAtStart = totalRows(this.stats);
    } catch (error) {
      this.startError = `${step}: ${describeError(error)}`;
      this.deps.error('Database start failed:', this.startError);
      return this.report();
    }

    const storage = this.storage;
    this.sunny.begin(storage.listSignals());
    this.summarizer = new Summarizer(storage, this.deps.timeZone);
    this.recorder = new Recorder({
      storage,
      // 0.4.29: with the lamps that have a number (`lamps.ts`).
      readDevice: async id => this.lamps.device(id, await this.readDevice(id)),
      selection: () =>
        this.lamps.selection(
          this.recordedSelection(),
          this.settingsValue(LAMPS_KEY)
        ),
      enabled: () => this.settingsValue(ENABLED_KEY) !== false,
      internal: () => this.internalSamples(),
      scheduler: this.deps.scheduler,
      onMinute: report => this.afterMinute(report),
      beforeMinute: () => this.renameStep(),
      onDeviceProblem: (entry, recovered) =>
        this.event(
          recovered ? 'device_ok' : 'device_problem',
          recovered
            ? `${entry.deviceName}: readable again`
            : `${entry.deviceName}: ${entry.error}`,
          { deviceId: entry.deviceId }
        ),
      log: this.deps.log,
      error: this.deps.error,
    });

    await this.checkWebApi();
    this.recorder.start();
    // History from Insights, a few minutes after the start so it does not
    // compete with the app and its devices starting up.
    this.startBackfill(storage);
    return this.report();
  }

  private startBackfill(storage: Storage): void {
    this.backfill = new InsightsBackfill({
      storage,
      source: () => this.deps.webApi(),
      selection: () => this.recordedSelection(),
      scheduler: this.deps.scheduler,
      event: (kind, text, data) => this.event(kind, text, data),
      log: this.deps.log,
      error: this.deps.error,
      merges: () => this.deviceMerges(),
      finished: rows => {
        if (rows > 0) this.deps.historyAdded?.();
        if (!this.backfillQueued) return;
        this.backfillQueued = false;
        this.backfillAgain();
      },
    });
    this.backfill.start();
  }

  /**
   * 0.4.27: the ticks changed (tab Opnemen, or the button
   * "Opnemen" on tab Apparaten): fetch the history of the new values now,
   * not only at the next start. What is done stays done (meta), so this
   * costs one request for the log list and two or three per new value. The
   * usual delay gives the recorder its minute to create them; a run that
   * still waits starts its delay over, a busy one is followed by another.
   */
  backfillAgain(): void {
    // Not started yet: the first run takes the new ticks along.
    if (!this.storage || !this.backfill) return;
    if (this.backfill.status.state === 'running') {
      this.backfillQueued = true;
      return;
    }
    this.backfill.stop();
    this.startBackfill(this.storage);
  }

  /**
   * Before each recorder minute, until done: the renamed capabilities.
   *
   * Not at start: the database starts inside the app's own onInit, before
   * Homey has started this app's devices, and then (◐, seen 03-12 on
   * 0.2.2) the Web API shows our own S2400 without capabilities, as it
   * shows a device whose app is switched off. Retried each minute while a
   * device is not ready, for at most RENAME_ATTEMPTS minutes.
   */
  private async renameStep(): Promise<void> {
    if (!this.renamePending) return;
    this.renameAttempts += 1;
    const ready = await this.mergeRenamed();
    if (ready || this.renameAttempts >= RENAME_ATTEMPTS) {
      this.renamePending = false;
      if (!ready) {
        this.deps.log(
          `Renamed capabilities: some devices not ready after ${this.renameAttempts} minutes, left as they are`
        );
      }
    }
  }

  /**
   * 0.2.1 renamed four capabilities (aecc_min_soc → battery_min_soc, …).
   * What was recorded under an old id continues under the new one, and the
   * ticks follow. True when every device involved could be judged; false
   * when one was unreadable or showed no capabilities (try again later).
   */
  private async mergeRenamed(): Promise<boolean> {
    const storage = this.storage;
    if (!storage) return true;
    let ready = true;
    try {
      const original = readSelection(this.settingsValue(SELECTION_KEY));
      let selection = original;
      for (const id of devicesWithRenamed(
        storage.listSignals(),
        original,
        RENAMED_CAPABILITIES
      )) {
        let device: DeviceSnapshot | null = null;
        try {
          device = await this.readDevice(id);
        } catch (error) {
          ready = false;
          this.deps.error(
            `Renamed capabilities: reading device ${id} failed:`,
            describeError(error)
          );
          continue;
        }
        // Gone from Homey: nothing to rename there (it can still be merged
        // into its successor on the Record tab).
        if (device === null) continue;
        // Starting up, or its app is switched off: judge it later.
        if (!hasRecordableCapability(device)) {
          ready = false;
          continue;
        }
        const summary = mergeRenamedOnDevice(
          storage,
          device,
          RENAMED_CAPABILITIES
        );
        if (summary !== null) {
          this.recorder?.forget(summary.keys);
          this.event(
            'merge',
            `${device.name}: renamed capabilities continue under their new name`,
            withoutKeys(summary)
          );
        }
        selection =
          selectionAfterMerge(selection, id, device, RENAMED_CAPABILITIES) ??
          selection;
      }
      if (selection !== original) {
        this.deps.settings().set(SELECTION_KEY, selection);
      }
    } catch (error) {
      this.deps.error(
        'Merging renamed capabilities failed:',
        describeError(error)
      );
      this.event(
        'merge_error',
        `renamed capabilities: ${describeError(error)}`
      );
      // Not every minute again: the event says what went wrong.
      return true;
    }
    return ready;
  }

  private rememberMerge(merge: DeviceMerge): void {
    try {
      // 0.6.4: what was merged into the old one goes on to the new one.
      const known = mergesAfter(this.deviceMerges(), merge.from, merge.to);
      this.storage?.setMeta(DEVICE_MERGES_META_KEY, JSON.stringify(known));
    } catch (error) {
      this.deps.error('Could not remember the merge:', describeError(error));
    }
  }

  /**
   * Which devices were merged into which: kept in meta since 0.2.5, and
   * for the merges of 0.2.3 and 0.2.4 read from their merge events (their
   * data holds from and to). Renames on one device are left out.
   */
  deviceMerges(): DeviceMerge[] {
    const storage = this.storage;
    if (!storage) return [];
    const found = new Map<string, DeviceMerge>();
    const add = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      const { from, to } = value as { from?: unknown; to?: unknown };
      if (isDeviceId(from) && isDeviceId(to) && from !== to) {
        found.set(`${from}>${to}`, { from, to });
      }
    };
    try {
      const raw = storage.getMeta(DEVICE_MERGES_META_KEY);
      const list: unknown = raw === null ? [] : JSON.parse(raw);
      if (Array.isArray(list)) list.forEach(add);
    } catch {
      // A damaged list: the events below still hold every merge.
    }
    try {
      const nowS = toEpochS(this.deps.scheduler.now());
      for (const event of storage.readEvents(0, nowS + 60)) {
        if (event.kind !== 'merge' || !event.data) continue;
        try {
          add(JSON.parse(event.data));
        } catch {
          // Not JSON: not a merge this app wrote.
        }
      }
    } catch (error) {
      this.deps.error('Could not read merge events:', describeError(error));
    }
    return [...found.values()];
  }

  /** Devices with recorded values that Homey no longer has in use. */
  async orphanDevices(): Promise<OrphanDevice[]> {
    if (!this.storage) throw new MergeError('database not open');
    const devices = parseDevices(await this.deps.webApi().getDevices());
    const all = findOrphans(this.storage.listSignals(), devices);
    const sight = await this.sight.look(
      all.filter(o => !o.inHomey).map(o => o.deviceId)
    );
    return all.flatMap(o => {
      if (sight.get(o.deviceId) === 'hidden') {
        return [{ ...o, hidden: true as const }];
      }
      // An empty list is a user who shares nothing, or Homey not answering as it
      // should: then nothing is said of the others.
      return devices.length === 0 ? [] : [o];
    });
  }

  /**
   * Merges every recorded value of device `from` into device `to`, for
   * good (the owner's choice, 03-12). `from` must be gone from Homey or have no
   * capabilities left; `to` must exist.
   */
  async mergeDevices(
    from: unknown,
    to: unknown
  ): Promise<Omit<MergeSummary, 'keys'>> {
    const storage = this.storage;
    const recorder = this.recorder;
    if (!storage || !recorder) throw new MergeError('database not open');
    if (!isDeviceId(from) || !isDeviceId(to)) {
      throw new MergeError('invalid device id');
    }
    if (from === to) {
      throw new MergeError('a device cannot be merged into itself');
    }
    if (openJournal(storage) !== null) {
      throw new MergeError('a replacement is not finished yet');
    }
    const recorded = storage.listSignals().filter(s => s.deviceId === from);
    if (recorded.length === 0) {
      throw new MergeError('no recorded values for this device');
    }
    const source = await this.readMerged(from);
    if (source !== null && hasRecordableCapability(source)) {
      throw new MergeError(
        'this device is still in use in Homey; only a device that is gone or has no capabilities left can be merged'
      );
    }
    const target = await this.readDevice(to);
    if (target === null) throw new MergeError('target device not found');

    await recorder.idle();
    // No await from here on: no recorder minute can start in between.
    // 0.6.4: from one moment on only the new device counts.
    const nowS = toEpochS(this.deps.scheduler.now());
    let summary: MergeSummary;
    try {
      summary = mergeDevice(storage, from, target, RENAMED_CAPABILITIES, {
        stopS: stopOf(storage, from, source, nowS),
        nowS,
        timeZone: this.deps.timeZone(),
      });
    } finally {
      // Also when it stopped halfway: a value that has moved may go on under
      // another signal id than the recorder knows.
      recorder.forget(
        recorded.flatMap(s => [
          s.key,
          signalKey(
            target.id,
            capabilityOn(s.capability, target, RENAMED_CAPABILITIES)
          ),
        ])
      );
    }
    const selection = selectionAfterMerge(
      readSelection(this.settingsValue(SELECTION_KEY)),
      from,
      target,
      RENAMED_CAPABILITIES
    );
    if (selection !== null) this.deps.settings().set(SELECTION_KEY, selection);
    const result = withoutKeys(summary);
    this.rememberMerge({ from, to: target.id });
    this.event(
      'merge',
      `${source?.name ?? recorded[0]?.deviceName ?? from} merged into ${target.name}`,
      result
    );
    this.refreshStats(true);
    return result;
  }

  // --- 0.6.4: "Vervangen door…" -----------------------------------------------

  /** At the start: what a stop cut short. */
  private finishReplace(storage: Storage): void {
    const r = resumeReplace(storage, this.deps.settings(), {
      nowS: toEpochS(this.deps.scheduler.now()),
      timeZone: this.deps.timeZone(),
    });
    if (r === null) return;
    const what = `${r.journal.fromName} replaced by ${r.journal.toName}`;
    if (r.error === null) this.event('replace_done', `${what}: finished`);
    else {
      this.deps.error('Replacement not finished:', r.error);
      this.event('replace_error', `${what}: ${r.error}`);
    }
  }

  /** A setting was set, by anyone (app.ts): see `settingSet`. */
  settingChanged(key: string): void {
    if (this.storage === null || !REPLACE_SETTINGS.includes(key)) return;
    try {
      settingSet(this.storage, key, this.settingsValue(key));
    } catch (error) {
      this.deps.error('Could not note the setting:', describeError(error));
    }
  }

  /** A replacement that is not finished, for the page; null = none. */
  openReplace(): {
    from: string;
    to: string;
    fromName: string;
    toName: string;
  } | null {
    const j = this.storage === null ? null : openJournal(this.storage);
    return j === null
      ? null
      : {
          from: j.from,
          to: j.to,
          fromName: j.fromName,
          toName: j.toName,
        };
  }

  /**
   * The last replacement, finished or not (it is kept until the next start):
   * for a page that got no answer to "Ja, vervangen".
   */
  lastReplace(): {
    from: string;
    to: string;
    atS: number;
    state: 'done' | 'open';
    paired: boolean;
  } | null {
    const j = this.storage ? readJournal(this.storage) : null;
    return j === null
      ? null
      : {
          from: j.from,
          to: j.to,
          atS: j.atS,
          state: j.step === 'done' ? 'done' : 'open',
          paired: j.paired,
        };
  }

  /** The meters with a task that "Vervangen door…" can start from. */
  async replaceableMeters(): Promise<
    Array<{ id: string; name: string; tasks: ReplaceTask[]; hidden?: true }>
  > {
    const devices = parseDevices(await this.deps.webApi().getDevices());
    const list = devicesWithTask(
      readRoles(this.settingsValue(ROLES_KEY)),
      devices,
      this.storage?.listSignals() ?? []
    );
    // 0.7.2: one that is only not shared with this app is not replaced.
    const here = new Set(devices.map(d => d.id));
    const sight = await this.sight.look(
      list.map(m => m.id).filter(id => !here.has(id))
    );
    return list.map(m =>
      sight.get(m.id) === 'hidden' ? { ...m, hidden: true as const } : m
    );
  }

  /**
   * 0.6.4: the plug a flow card means: the one that took over from the plug
   * it was made with. Not when that plug is recorded again: it is then used
   * for something else.
   */
  aliasOf(id: unknown): unknown {
    if (typeof id !== 'string' || this.storage === null) return id;
    try {
      const to = readDeviceAliases(this.storage.getMeta(DEVICE_ALIASES_META))[
        id
      ];
      if (to === undefined) return id;
      const ticks = readSelection(this.settingsValue(SELECTION_KEY));
      return ticks.devices[id] === undefined ? to : id;
    } catch {
      return id;
    }
  }

  private replaceHost(): ReplaceHost | null {
    return this.deps.replaceHost?.() ?? null;
  }

  private judge(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    from: string,
    to: string,
    oldSight: ReplaceInput['oldSight']
  ): ReplaceCheck {
    const nowMs = this.deps.scheduler.now();
    const nowS = toEpochS(nowMs);
    const signals = storage.listSignals();
    const device = devices.find(d => d.id === from) ?? null;
    const target = devices.find(d => d.id === to);
    // Side by side: up to where the old one stopped, also when the new one
    // already counts by then. Of the value they did so for the longest: not
    // every device has a power.
    const stoppedS = stopOf(storage, from, device, nowS);
    const both = Math.max(
      0,
      ...signals
        .filter(s => s.deviceId === from)
        .map(a => {
          const key = signalKey(
            to,
            target === undefined
              ? a.capability
              : capabilityOn(a.capability, target, RENAMED_CAPABILITIES)
          );
          const b = signals.find(s => s.key === key);
          return b === undefined
            ? 0
            : bothMeasured(storage, a, b, stoppedS).reduce(
                (n, [f, t]) => n + (t - f) / 900,
                0
              );
        })
    );
    const open = openJournal(storage);
    return checkReplace({
      nowMs,
      from,
      to,
      devices,
      signals,
      settings: Object.fromEntries(
        REPLACE_SETTINGS.map(k => [k, this.settingsValue(k)])
      ),
      busy: open === null ? null : { from: open.from, to: open.to },
      cutS: cutOf(storage, from, to, device, nowS),
      bothQuarters: both,
      appliance: this.replaceHost()?.applianceNow(from) ?? null,
      oldSight,
      oldAwayMs: this.oldAwayMs(storage, signals, from, nowS),
    });
  }

  /**
   * 0.7.8: since when Homey cannot reach the old device. The plan service looks
   * once every few minutes; a plug that came back in between is not away since
   * then, and the recorder, which looks every minute, knows that.
   */
  private oldAwayMs(
    storage: Storage,
    signals: readonly SignalRow[],
    from: string,
    nowS: number
  ): number | null {
    const since = this.replaceHost()?.awaySince(from) ?? null;
    if (since === null) return null;
    // Per value: a minute is written when it changes and at every quarter, and
    // "nothing" once it is away. So without that it was there all along.
    const last = new Map<number, number | null>();
    for (const s of signals) if (s.deviceId === from) last.set(s.id, null);
    const fromS = quarterStart(nowS - SILENT_MS / 1000);
    for (const r of storage.readRaw(fromS, nowS + 1)) {
      if (!last.has(r.signalId)) continue;
      const until = last.get(r.signalId)!;
      if (r.value !== null) last.set(r.signalId, Infinity);
      else if (until === Infinity) last.set(r.signalId, r.ts);
    }
    return Math.max(
      since,
      ...[...last.values()].map(at => Math.min(at ?? 0, nowS) * 1000)
    );
  }

  /**
   * 0.7.2: of the old device, when it is not in Homey's list: asked now, not
   * from memory: its past moves for good.
   */
  private async oldSight(
    devices: readonly DeviceSnapshot[],
    from: string
  ): Promise<ReplaceInput['oldSight']> {
    if (devices.some(d => d.id === from)) return undefined;
    const seen = await this.sight.look([from], { again: true });
    return seen.get(from) ?? 'unsure';
  }

  /**
   * What would move when `to` takes the place of `from`, and whether it may.
   * Without `to`: which devices it could be. Reads only.
   */
  async checkReplacement(from: unknown, to: unknown): Promise<ReplaceAnswer> {
    const storage = this.storage;
    if (!storage) throw new MergeError('database not open');
    if (!isDeviceId(from) || (to != null && !isDeviceId(to))) {
      throw new MergeError('invalid device id');
    }
    const devices = parseDevices(await this.deps.webApi().getDevices());
    if (to == null) {
      return {
        ok: true,
        candidates: replaceCandidates(from, {
          devices,
          signals: storage.listSignals(),
          settings: Object.fromEntries(
            REPLACE_SETTINGS.map(k => [k, this.settingsValue(k)])
          ),
          seen: readSeen(storage.getMeta(SEEN_META)) ?? {},
          hints: this.replaceHost()?.replaceHints() ?? [],
        }),
      };
    }
    return this.judge(
      storage,
      devices,
      from,
      to as string,
      await this.oldSight(devices, from)
    );
  }

  /**
   * "Ja, vervangen": everything of `from` goes on under `to`, at a moment in
   * which the app plans, checks, records and writes nothing. `code` is that of
   * the list the user confirmed; when that list has changed since, nothing is
   * done and the new list goes back. One that was cut short is finished.
   */
  async replaceDevice(
    from: unknown,
    to: unknown,
    code: unknown
  ): Promise<ReplaceAnswer> {
    const recorder = this.recorder;
    if (!this.storage || !recorder) throw new MergeError('database not open');
    if (!isDeviceId(from) || !isDeviceId(to)) {
      throw new MergeError('invalid device id');
    }
    const host = this.replaceHost();
    let devices: DeviceSnapshot[] = [];
    let oldSight: ReplaceInput['oldSight'];
    // Inside the gate, so that what is judged is what is there at that moment.
    const before = async (): Promise<void> => {
      devices = parseDevices(await this.deps.webApi().getDevices());
      oldSight = await this.oldSight(devices, from);
      await recorder.idle();
    };
    const work = (): ReplaceAnswer =>
      this.replaceNow(recorder, devices, from, to, code, host, oldSight);
    if (host === null) {
      await before();
      return work();
    }
    try {
      return await host.betweenRuns(work, before);
    } catch (error) {
      if (error instanceof GateBusy) return { ok: false, state: 'waiting' };
      throw error;
    }
  }

  /** No await in here: nothing of the app can come in between. */
  private replaceNow(
    recorder: Recorder,
    devices: readonly DeviceSnapshot[],
    from: string,
    to: string,
    code: unknown,
    host: ReplaceHost | null,
    oldSight: ReplaceInput['oldSight']
  ): ReplaceAnswer {
    const storage = this.storage;
    if (!storage) throw new MergeError('database not open');
    const nowS = toEpochS(this.deps.scheduler.now());
    const timeZone = this.deps.timeZone();
    const target = devices.find(d => d.id === to);
    let journal = openJournal(storage);
    let check: ReplaceCheck | null = null;
    if (journal === null || journal.from !== from || journal.to !== to) {
      check = this.judge(storage, devices, from, to, oldSight);
      if (!check.ok || target === undefined) return check;
      if (check.code !== code) return { ...check, ok: false, state: 'changed' };
      journal = this.newJournal(storage, devices, target, check, host, nowS);
      storage.setMeta(REPLACE_META, JSON.stringify(journal));
    }
    const roles = readRoles(this.settingsValue(ROLES_KEY));
    // Also the tasks the user gave the new one himself: their past moves now.
    const tasks = rolesOf(roles, tookOver(roles, from, to) ? to : from);
    // The Insights run keeps its lists in memory: it starts again after this.
    this.backfill?.stop();
    const out = runReplace(storage, this.deps.settings(), journal, {
      nowS,
      timeZone,
    });
    recorder.forget(journal.signals.flatMap(m => [m.from, m.to]));
    // The change of the ticks may have started one already.
    this.backfill?.stop();
    this.startBackfill(storage);
    if (out.error !== null) {
      this.deps.error('Replacement not finished:', out.error);
      this.event(
        'replace_error',
        `${journal.fromName} replaced by ${journal.toName}: ${out.error}`
      );
    }
    if (out.state !== 'none') {
      const now = readRoles(this.settingsValue(ROLES_KEY));
      host?.deviceReplaced({
        from,
        to,
        toName: target?.name ?? journal.toName,
        w: check?.new.w ?? null,
        settings: out.settings,
        tasks: tasks.map(t => {
          const ref = now?.current[t.role]?.[t.slot] ?? t.ref;
          return {
            role: t.role,
            before: `${from}/${t.ref.capability}`,
            after: `${ref.deviceId}/${ref.capability}`,
          };
        }),
      });
    }
    this.refreshStats(true);
    return {
      ...(check ?? {}),
      ok: out.state !== 'none',
      state: out.state,
      error: out.error,
      paired: journal.paired,
    };
  }

  private newJournal(
    storage: Storage,
    devices: readonly DeviceSnapshot[],
    target: DeviceSnapshot,
    check: ReplaceCheck,
    host: ReplaceHost | null,
    nowS: number
  ): ReplaceJournal {
    const from = check.old.id;
    const roles = readRoles(this.settingsValue(ROLES_KEY));
    const tasks = rolesOf(roles, from);
    return {
      v: 1,
      from,
      to: target.id,
      fromName: check.old.name,
      toName: target.name,
      atS: nowS,
      cutS: check.cutS,
      target: targetOf(target),
      signals: signalMoves(
        storage,
        from,
        target,
        RENAMED_CAPABILITIES,
        {
          stopS: stopOf(
            storage,
            from,
            devices.find(d => d.id === from) ?? null,
            nowS
          ),
          nowS,
        },
        new Set(tasks.map(t => t.ref.capability))
      ),
      paired: devices.some(d => d.id === from),
      role:
        tasks.length > 0 || rolesOf(roles, target.id).length > 0
          ? null
          : (host?.applianceNow(from)?.role ??
            kindOf(devices.find(d => d.id === from))),
      step: 'ready',
    };
  }

  private report(): StartReport {
    return {
      layer: this.layer,
      location: maskLocation(this.storage?.location ?? null),
      attempts: this.attempts,
      journalMode: this.journalMode,
      error: this.startError,
      webApi: this.webApiStatus,
    };
  }

  /** Proves the permission and token work: one read of the device list. */
  private async checkWebApi(): Promise<void> {
    const status: WebApiStatus = {
      ok: false,
      error: null,
      devices: null,
      localUrl: null,
      checkedAt: this.deps.scheduler.now(),
    };
    try {
      const api = this.deps.webApi();
      status.localUrl = await api.localUrl();
      const devices = parseDevices(await api.getDevices());
      status.devices = devices.length;
      status.ok = true;
      this.propose(devices);
    } catch (error) {
      status.error = describeError(error);
      this.event('webapi_error', `Web API: ${status.error}`);
    }
    this.webApiStatus = status;
  }

  /**
   * 0.7.2: the device that is merged into another one, for good. Null: Homey has
   * it no longer. One that is only not shared with this app is still there.
   */
  private async readMerged(id: string) {
    try {
      return parseDevice(await this.deps.webApi().getDevice(id));
    } catch (error) {
      if (isDeviceHidden(error)) {
        throw new MergeError(
          'this device is still in Homey, but not shared with this app; share it again, or remove it from Homey first'
        );
      }
      if (isDeviceGone(error)) return null;
      throw error;
    }
  }

  private async readDevice(id: string) {
    try {
      const raw = await this.deps.webApi().getDevice(id);
      if (this.webApiStatus.ok !== true) {
        this.webApiStatus = { ...this.webApiStatus, ok: true, error: null };
      }
      const device = parseDevice(raw);
      if (device === null) return null;
      return this.sunny.see(this.deps.ownValues?.(device) ?? device);
    } catch (error) {
      if (isDeviceGone(error)) return null;
      throw error;
    }
  }

  private internalSamples(): InternalSample[] {
    const cells = this.cellSamples();
    const memory = this.deps.memory();
    if (!memory) return cells;
    return [
      ...cells,
      {
        name: 'heap_used_mb',
        title: 'Heap used',
        units: 'MB',
        value: memory.heapUsedMb,
      },
      {
        name: 'max_rss_mb',
        title: 'Peak RSS',
        units: 'MB',
        value: memory.maxRssMb,
      },
      // 0.4.8 (crash 12-12): what grows when the peak climbs.
      {
        name: 'heap_total_mb',
        title: 'Heap total',
        units: 'MB',
        value: memory.heapTotalMb,
      },
      {
        name: 'external_mb',
        title: 'External',
        units: 'MB',
        value: memory.externalMb,
      },
      { name: 'rss_mb', title: 'RSS', units: 'MB', value: memory.rssMb },
    ].filter(s => typeof s.value === 'number');
  }

  /**
   * 0.4.27: the two powers of the cells, per minute. Only when the
   * battery reports them: without a value no signal is made.
   */
  private cellSamples(): InternalSample[] {
    try {
      const cells = this.deps.cells?.();
      if (!cells) return [];
      return [
        {
          name: 'cells_charge_w',
          title: 'Cells: charging (battery)',
          units: 'W',
          value: cells.chargeW,
        },
        {
          name: 'cells_discharge_w',
          title: 'Cells: discharging (battery)',
          units: 'W',
          value: cells.dischargeW,
        },
      ].filter(s => s.value !== null);
    } catch {
      return []; // the recorder runs on without them
    }
  }

  /**
   * 0.4.27: once per local day the finished days that are not kept
   * yet (`battery-efficiency.ts`), as soon as the last quarter of yesterday
   * is in; after an install 14 days per minute until the past is done.
   */
  private fillEfficiency(storage: Storage, nowS: number): void {
    const batteries = effBatteries(readRoles(this.settingsValue(ROLES_KEY)));
    if (batteries.length === 0) return;
    const zone = this.deps.timeZone();
    const today = localDate(nowS, zone);
    const key = `${today} ${JSON.stringify(batteries)}`;
    if (this.effDone === key) return;
    const summarised = Number(storage.getMeta(META.quarterNext) ?? 0);
    if (!(summarised >= localDayStart(nowS, zone))) return;
    this.effDone = key; // also when it fails: tomorrow again
    for (const b of batteries) {
      const n = fillEffDays(storage, b.batteryId, b.keys, today, zone);
      if (n >= EFF_FILL_DAYS) this.effDone = null; // more next minute
    }
  }

  private afterMinute(report: MinuteReport): void {
    const storage = this.storage;
    const summarizer = this.summarizer;
    if (!storage || !summarizer) return;
    const nowS = toEpochS(this.deps.scheduler.now());
    try {
      memProbe.run('database · samenvatten', () => summarizer.run(nowS));
      this.summaryError = null;
    } catch (error) {
      this.summaryError = describeError(error);
      this.deps.error('Summary failed:', this.summaryError);
    }
    try {
      const zone = this.deps.timeZone();
      const pruned = memProbe.run('database · opschonen', () =>
        summarizer.pruneIfDue(
          nowS,
          clampRetentionDays(this.settingsValue(RETENTION_KEY)),
          localDate(nowS, zone)
        )
      );
      if (pruned && (pruned.raw > 0 || pruned.minutes > 0)) {
        this.event(
          'prune',
          `removed ${pruned.raw} raw values and ${pruned.minutes} minutes`,
          pruned
        );
        this.refreshStats(true);
      }
    } catch (error) {
      this.deps.error('Prune failed:', describeError(error));
    }
    try {
      memProbe.run('database · rendement van de accu', () =>
        this.fillEfficiency(storage, nowS)
      );
    } catch (error) {
      this.deps.error('Battery efficiency failed:', describeError(error));
    }
    if (report.durationMs > 30_000) {
      this.event('slow_minute', `minute took ${report.durationMs} ms`, report);
    }
  }

  private refreshStats(force = false): void {
    if (!this.storage) return;
    const now = this.deps.scheduler.now();
    if (!force && this.statsAt !== null && now - this.statsAt < STATS_TTL_MS) {
      return;
    }
    try {
      const storage = this.storage;
      this.stats = memProbe.run('database · tellen', () => storage.stats());
      this.statsAt = now;
    } catch (error) {
      this.deps.error('Stats failed:', describeError(error));
    }
  }

  status(): RecorderStatus {
    this.refreshStats();
    // 0.7.1: what is recorded: the ticks, the roles and the battery itself.
    const selection = this.recordedSelection();
    const signals = selectionSize(selection);
    const now = this.deps.scheduler.now();
    const hours =
      this.startedAt === null
        ? 0
        : Math.max(0, (now - this.startedAt) / 3_600_000);
    const bytesNow = this.stats?.bytes ?? null;
    // Growth is measured on the main file: the write-ahead log grows to a
    // few MB, is folded back and then reused, so it says little per day.
    const mainNow = mainBytes(this.stats);
    const rows = this.recorder?.rowsWritten ?? 0;
    const measured =
      mainNow !== null && this.bytesAtStart !== null && hours >= 0.25
        ? ((mainNow - this.bytesAtStart) / hours) * 24
        : null;
    // Bytes per row over every table (raw, summaries, context, …), not raw
    // rows alone, which made the figure look about four times too high.
    const rowsNow = totalRows(this.stats);
    const rowsAdded =
      rowsNow !== null && this.rowsAtStart !== null
        ? rowsNow - this.rowsAtStart
        : null;
    let events: EventRow[] = [];
    let quarterNext: number | null = null;
    let hourNext: number | null = null;
    let dayNext: number | null = null;
    if (this.storage) {
      try {
        const nowS = toEpochS(now);
        events = recentEvents(
          this.storage.readEvents(nowS - 2 * DAY_S, nowS + 60)
        );
        const meta = (key: string): number | null => {
          const v = this.storage?.getMeta(key) ?? null;
          return v === null ? null : Number(v);
        };
        quarterNext = meta(META.quarterNext);
        hourNext = meta(META.hourNext);
        dayNext = meta(META.dayNext);
      } catch (error) {
        this.deps.error('Status read failed:', describeError(error));
      }
    }
    return {
      startedAt: this.startedAt,
      storage: {
        layer: this.layer,
        kind: this.storage?.kind ?? null,
        location: maskLocation(this.storage?.location ?? null),
        journalMode: this.journalMode,
        attempts: this.attempts,
        error: this.startError,
        stats: this.stats,
        statsAt: this.statsAt,
      },
      recorder: {
        enabled: this.settingsValue(ENABLED_KEY) !== false,
        selectedSignals: signals,
        selectedDevices: Object.keys(selection.devices).length,
        lastMinute: this.recorder?.lastReport ?? null,
        skipped: this.recorder?.skipped ?? 0,
        rowsWritten: this.recorder?.rowsWritten ?? 0,
        errors: [...(this.recorder?.recentErrors ?? [])].reverse(),
      },
      summary: { quarterNext, hourNext, dayNext, lastError: this.summaryError },
      retentionDays: clampRetentionDays(this.settingsValue(RETENTION_KEY)),
      growth: {
        hours: round(hours, 2),
        bytesAtStart: this.bytesAtStart,
        bytesNow,
        measuredMbPerDay: measured === null ? null : round(measured / 1e6, 2),
        rowsPerHour: hours >= 0.25 ? Math.round(rows / hours) : null,
        walBytes: this.stats?.walBytes ?? null,
        rowsAdded,
        bytesPerRow:
          measured !== null &&
          mainNow !== null &&
          this.bytesAtStart !== null &&
          rowsAdded !== null &&
          rowsAdded > 0
            ? Math.round((mainNow - this.bytesAtStart) / rowsAdded)
            : null,
        // Upper bound: every selected signal (+2 app values) every minute.
        estimateMbPerDay: round(
          ((signals + Math.max(2, this.internalSamples().length)) *
            1440 *
            ESTIMATED_BYTES_PER_RAW_ROW) /
            1e6,
          2
        ),
      },
      memory: this.deps.memory(),
      webApi: this.webApiStatus,
      lastValues: [...(this.recorder?.lastValues.values() ?? [])]
        .sort(
          (a, b) =>
            a.deviceName.localeCompare(b.deviceName) ||
            a.title.localeCompare(b.title)
        )
        .slice(0, MAX_LAST_VALUES),
      events,
      backfill: this.backfill ? { ...this.backfill.status } : null,
      estimate: this.estimate(hours, rows),
      balance: memProbe.run('database · accu per dag', () => this.balance(now)),
      memSteps: this.deps.memSteps?.() ?? [],
    };
  }

  private balance(nowMs: number): BatteryBalance[] {
    const storage = this.storage;
    const roles = readRoles(this.settingsValue(ROLES_KEY));
    if (!storage || !roles) return [];
    try {
      const zone = this.deps.timeZone();
      const nowS = toEpochS(nowMs);
      const fromS = localDayStart(nowS - 6 * DAY_S, zone);
      const names = new Map(
        storage.listSignals().map(s => [s.deviceId, s.deviceName])
      );
      const pv = (roles.current.pv_dc ?? []).map(
        r => `${r.deviceId}/${r.capability}`
      );
      const out: BatteryBalance[] = [];
      const today = localDate(nowS, zone);
      // 0.3.7: weeks, months and years from kept days, back to 1 January
      // of last year.
      const firstDate = `${Number(today.slice(0, 4)) - 1}-01-01`;
      const firstS = localDateStart(firstDate, zone) ?? fromS;
      const plan = this.effPlan();
      const weekStart = readWeekStart(this.settingsValue(WEEK_START_KEY));
      for (const [role, refs] of Object.entries(roles.current)) {
        const meter = refs[0];
        if (!role.startsWith(BATTERY_METER) || !meter) continue;
        const batteryId = role.slice(BATTERY_METER.length);
        const keys = {
          meter: `${meter.deviceId}/${meter.capability}`,
          battery: `${batteryId}/measure_power`,
          soc: `${batteryId}/measure_battery`,
          pv,
        };
        // 0.5.1: the capacity, for the change of charge.
        const days = dailyBalance(
          storage,
          keys,
          fromS,
          nowS + 60,
          zone,
          plan.capKwh
        );
        const kept = keptDays(storage, batteryId, firstS, nowS + 60);
        const added = fillDays(
          storage,
          keys,
          batteryId,
          keptDates(kept),
          today,
          firstDate,
          zone
        );
        const todayLive = days.filter(d => d.date === today);
        out.push({
          batteryId,
          name: names.get(batteryId) ?? batteryId,
          meterName: names.get(meter.deviceId) ?? meter.deviceId,
          // 0.5.4: with where the power went (`flow`), per day
          // and per period; worked out here, not kept.
          days: days.map(d => withFlow(d, plan.capKwh, plan.ownW)),
          periods: sumPeriods(
            [...kept, ...added, ...todayLive],
            today,
            plan.capKwh,
            weekStart
          ).map(p => withFlow(p, plan.capKwh, plan.ownW)),
          eff: efficiencyView(
            keptEffDays(
              storage,
              batteryId,
              nowS - (EFF_BACK_DAYS + 1) * DAY_S,
              nowS
            ),
            plan,
            zone
          ),
          // 0.5.5: from the day summaries of its charge, back as far as
          // the periods (one signal; when the page asks, not per plan run).
          lastFull: readLastFull(storage, keys.soc, firstS, nowS, zone),
        });
      }
      return out;
    } catch (error) {
      this.deps.error('Battery balance failed:', describeError(error));
      return [];
    }
  }

  /** What the plan reckons with now (tab Instellingen). */
  private effPlan(): EffPlan {
    const { values } = readPlanSettings(this.settingsValue(PLAN_SETTINGS_KEY));
    const { etaC, etaD, etaDC, ownW, capKwh } = plannerConfig(values).battery;
    return { etaC, etaD, etaDC, ownW, capKwh };
  }

  private estimate(hours: number, rows: number): StorageEstimate {
    // Values recorded as numbers (text values go to context) plus the app's
    // own values (0.4.8: two to five): what the measured rows were for.
    let numeric = Math.max(2, this.internalSamples().length);
    try {
      const selection = this.recordedSelection();
      numeric += (this.storage?.listSignals() ?? []).filter(s =>
        selection.devices[s.deviceId]?.caps.includes(s.capability)
      ).length;
    } catch {
      // Counted as far as it went.
    }
    const measured = hours >= 0.25 && rows > 0;
    const space = (
      this.deps.diskSpace ?? (() => diskSpaceOf(this.deps.userdataDir))
    )();
    return {
      rawRowsPerSignalPerDay: measured
        ? Math.round(((rows / hours) * 24) / numeric)
        : FALLBACK_RAW_ROWS_PER_SIGNAL_PER_DAY,
      measured,
      rawBytesPerRow: RAW_BYTES_PER_ROW,
      summaryRowsPerSignalPerDay: SUMMARY_ROWS_PER_SIGNAL_PER_DAY,
      summaryBytesPerRow: SUMMARY_BYTES_PER_ROW,
      freeBytes: space?.free ?? null,
      totalBytes: space?.total ?? null,
    };
  }

  /**
   * Ticked values plus every value that fills a role (0.2.6), and (0.7.1) the
   * power and the charge of the app's own battery.
   */
  private recordedSelection(ticks = this.settingsValue(SELECTION_KEY)) {
    return withRoles(
      readSelection(ticks),
      readRoles(this.settingsValue(ROLES_KEY)),
      this.own.map(b => ({ ...b, sun: this.sunny.has(b.id) }))
    );
  }

  /** 0.7.1: the app's own batteries in Homey, as of the last list read. */
  private own: ReadonlyArray<{ id: string; name: string }> = [];
  /** 0.7.2: of those the ones with panels of their own. */
  private readonly sunny = new SunOnBattery();

  /**
   * 0.7.1: somebody read Homey's devices (the plan run does every five
   * minutes): a battery that was paired since is recorded from now on, one
   * that was removed no longer. An empty list is no list.
   */
  seeDevices(devices: readonly DeviceSnapshot[]): void {
    if (devices.length === 0) return;
    this.own = batteriesOf(devices).map(({ id, name }) => ({ id, name }));
    // 0.7.2: also at every plan run: a meter somebody adds later is seen then.
    this.fit = fitOf(suggestRoles(devices));
  }

  /**
   * 0.7.0: the roles Homey has a device for, by the app's own proposal, as of
   * the last look at all devices (at the start, at a plan run, and when Meters
   * en zon is opened); null before one. For "Begin hier": it reads nothing
   * itself. 0.7.2: with `GRID_METER` when that is more than the battery itself.
   */
  private fit: string[] | null = null;

  rolesFit(): readonly string[] | null {
    return this.fit;
  }

  private propose(devices: readonly DeviceSnapshot[]) {
    this.seeDevices(devices);
    return suggestRoles(devices);
  }

  /** The Sources tab: current roles, a suggestion and the choices. */
  async rolesView(): Promise<{
    current: Record<string, RoleRef[]> | null;
    suggested: Record<string, RoleRef[]>;
    history: RoleHistoryEntry[];
    batteries: { id: string; name: string }[];
    candidates: Record<string, Candidate[]>;
    /**
     * 0.4.4: per solar device, whether its energy meter
     * (`meter_power`) is recorded: with it a hanging reading is recognised
     * in daylight too, without only after dark. 0.7.2: null: it has none, so
     * there is nothing to tick either.
     */
    meters: Record<string, boolean | null>;
    /**
     * 0.7.1: devices with a task that Homey does not have for the app now, with
     * the name they were recorded with last; null: never recorded.
     */
    gone: Record<string, string | null>;
    /** 0.7.2: of those the ones that are only not shared with this app. */
    hidden: string[];
  }> {
    const devices = parseDevices(await this.deps.webApi().getDevices());
    const roles = readRoles(this.settingsValue(ROLES_KEY));
    const batteries = batteriesOf(devices);
    const options: Record<string, Candidate[]> = {};
    for (const def of ROLE_DEFS) options[def.id] = candidates(def.id, devices);
    for (const b of batteries) {
      const role = `${BATTERY_METER}${b.id}`;
      options[role] = candidates(role, devices);
    }
    const signals = this.storage?.listSignals() ?? [];
    const recorded = new Set(signals.map(s => s.key));
    const here = new Set(devices.map(d => d.id));
    const missing = Object.values(roles?.current ?? {})
      .flat()
      .map(r => r.deviceId)
      .filter(id => !here.has(id));
    const sight = await this.sight.look(missing);
    const gone: Record<string, string | null> = {};
    for (const id of missing) {
      // An empty list is a user who shares nothing, or Homey not answering as
      // it should.
      if (here.size === 0 && sight.get(id) !== 'hidden') continue;
      gone[id] = signals.find(s => s.deviceId === id)?.deviceName ?? null;
    }
    const meters: Record<string, boolean | null> = {};
    for (const role of ['pv_ac', 'pv_dc']) {
      for (const r of roles?.current[role] ?? []) {
        const now = devices.find(d => d.id === r.deviceId);
        meters[r.deviceId] =
          recorded.has(`${r.deviceId}/meter_power`) ||
          (now && now.capabilities.meter_power === undefined ? null : false);
      }
    }
    return {
      current: roles?.current ?? null,
      suggested: this.propose(devices),
      history: roles?.history ?? [],
      batteries: batteries.map(b => ({ id: b.id, name: b.name })),
      candidates: options,
      meters,
      gone,
      hidden: Object.keys(gone).filter(id => sight.get(id) === 'hidden'),
    };
  }

  /** Saves the roles; a source that changes gets its moment. */
  saveRoles(body: unknown): Roles {
    const next =
      typeof body === 'object' && body !== null
        ? readCurrent((body as { current?: unknown }).current)
        : {};
    const roles = applyRoles(
      readRoles(this.settingsValue(ROLES_KEY)),
      next,
      toEpochS(this.deps.scheduler.now())
    );
    this.deps.settings().set(ROLES_KEY, roles);
    this.event('roles', 'sources with roles saved', roles.current);
    return roles;
  }

  /** Devices and capabilities for the "Record" tab. */
  async deviceOptions(): Promise<DeviceOption[]> {
    const api = this.deps.webApi();
    const [devices, zones] = await Promise.all([
      api.getDevices(),
      api.getZones().catch(() => ({})),
    ]);
    const parsed = parseDevices(devices);
    this.webApiStatus = {
      ...this.webApiStatus,
      ok: true,
      error: null,
      devices: parsed.length,
      checkedAt: this.deps.scheduler.now(),
    };
    this.seeDevices(parsed);
    const always = this.recordedSelection(null).devices;
    return deviceOptions(
      parsed,
      parseZones(zones),
      this.useOf(),
      (id, capability) => always[id]?.caps.includes(capability) === true
    );
  }

  /**
   * 0.4.27: what the app does with a value. Only once the grid meter
   * is saved: before that the app takes it for a plug.
   */
  private useOf():
    ((device: DeviceSnapshot, capability: string) => ValueUse) | undefined {
    const roles = readRoles(this.settingsValue(ROLES_KEY));
    if (roles === null || !roles.current.grid) return undefined;
    const group = readGroupSettings(this.settingsValue(GROUP_KEY));
    const ctx = useContext(
      roles,
      readApplianceSettings(this.settingsValue(APPLIANCES_KEY)),
      group.shared ? group.plugs : [],
      parsePlanes(this.settingsValue(SOLAR_PLANES_KEY)).planes.flatMap(p =>
        p.measured ? [p.measured] : []
      )
    );
    return (device, capability) => valueUse(ctx, device, capability);
  }

  /**
   * 0.4.9: the last recorded number of a signal ("<device>/<capability>")
   * when it is at most 5 minutes old, else null (widget Energiestromen).
   */
  /**
   * 0.4.17: as currentValue, but undefined when the signal is not
   * recorded at all (the caller may then read the device itself).
   */
  currentOrUnknown(key: string, nowMs = Date.now()): number | null | undefined {
    if (!this.recorder?.lastValues.has(key)) return undefined;
    return this.currentValue(key, nowMs);
  }

  currentValue(key: string, nowMs = Date.now()): number | null {
    const v = this.recorder?.lastValues.get(key);
    if (!v || typeof v.value !== 'number') return null;
    // 0.4.10: `at` is in epoch seconds (the recorder's minute).
    return nowMs - v.at * 1000 <= 5 * 60_000 ? v.value : null;
  }

  exportCsv(query: ExportQuery): ExportResult {
    if (!this.storage) throw new Error('database not open');
    return exportCsv(this.storage, query, this.deps.timeZone());
  }

  /** Register-watch changes (0.1.0) into the context table. */
  recordRegisterChanges(
    deviceKey: string,
    changes: readonly ValueChange[]
  ): void {
    if (!this.storage || changes.length === 0) return;
    try {
      this.storage.writeContext(
        changes.map(c => {
          const ms = Date.parse(c.at);
          return {
            ts: toEpochS(Number.isFinite(ms) ? ms : this.deps.scheduler.now()),
            source: `battery:${deviceKey}`,
            key: `${c.source}:${c.key}`,
            value: c.to,
          };
        })
      );
    } catch (error) {
      this.deps.error(
        'Could not store register changes:',
        describeError(error)
      );
    }
  }

  /** The open database, for the shadow EMS (0.2.9); null until started. */
  storageHandle(): Storage | null {
    return this.storage;
  }

  /**
   * P20 (first use): the Insights catch-up in three numbers, for the wait
   * for the first plan on tab Overzicht and Plan; null before the start.
   */
  backfillBrief(): { state: string; done: number; total: number } | null {
    const b = this.backfill?.status;
    return b ? { state: b.state, done: b.done, total: b.total } : null;
  }

  /**
   * 0.6.9: whether recording works, in a few values and without touching the
   * database (status() reads it), for the faults on tab Overview and System
   * (`lib/view/app-faults.ts`).
   */
  recorderBrief(): RecorderBrief {
    return {
      startedAt: this.startedAt,
      storageError: this.storage === null ? this.startError : null,
      layerMoved: this.moved
        ? {
            ...this.moved,
            error: this.attempts.find(a => !a.ok)?.error ?? null,
          }
        : null,
      enabled: this.settingsValue(ENABLED_KEY) !== false,
      offMs: this.recorder?.offMs ?? null,
      lastTs: this.recorder?.lastReport?.ts ?? null,
      lastGoodTs: this.recorder?.lastGoodTs ?? null,
    };
  }

  /**
   * One control write to a battery (0.2.8, time-outs): event `write`
   * with the operation, the result and how long it took, so the reply time
   * per command can be exported (table event) and set against the EMS log.
   */
  recordControlWrite(deviceKey: string, write: ControlWriteRecord): void {
    const verify =
      write.verified === null
        ? 'not read back'
        : write.verified
          ? 'read back ok'
          : 'read back differs';
    const again =
      write.again === undefined
        ? ''
        : `, once more because the battery did not take it (${write.again})`;
    this.event(
      'write',
      `${write.operation}${again}: ${write.ok ? 'ok' : 'failed'} in ${write.writeMs} ms` +
        ` (waited ${write.waitMs} ms, ${write.attempts} attempt(s), ${verify})`,
      { device: deviceKey, ...write }
    );
  }

  stop(): void {
    this.recorder?.stop();
    this.backfill?.stop();
    // Tells a clean stop (update, restart from the app list) apart from a
    // hard one, which leaves no app_stop before the next app_start.
    this.event('app_stop', 'app stopped');
    try {
      this.storage?.close();
    } catch (error) {
      this.deps.error('Database close failed:', describeError(error));
    }
    this.storage = null;
  }
}

export interface ControlWriteRecord {
  operation: string;
  ok: boolean;
  attempts: number;
  waitMs: number;
  writeMs: number;
  /** null: no answer to the read-back; false: the battery holds other values. */
  verified: boolean | null;
  /** 0.7.1: the same order for the 1st or 2nd time more (order-repeat.ts). */
  again?: number;
}

export interface RecorderHost {
  readonly recorderService: RecorderService | null;
}

/** The app's recorder service, or null (unit tests, start failed). */
export function recorderHost(app: unknown): RecorderService | null {
  if (typeof app !== 'object' || app === null) return null;
  const service = (app as { recorderService?: unknown }).recorderService;
  return service instanceof RecorderService ? service : null;
}
