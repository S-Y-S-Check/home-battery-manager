import type { SerialEchoStatus } from '../transport/client';
import type { OwnStaleStats } from '../protocol/data-fresh';
import { describeError } from '../logger';
import type { CommandCheck, Scheduler } from '../session';
import type { ControlFieldsResult } from '../session';
import type { ControlMoment, SwitchRead } from './control-moment';
import {
  commandStep,
  readCommandDiag,
  type CommandDiag,
} from './command-check';
import type { ControlSettingsRead } from './control-settings';
import { storedDump } from './diag-export';
import { ControlWatch, type ControlWatchDeps } from './control-watch-runner';
import { DiagStore, type BaseDiag } from './diag-store';
import {
  describeInventoryChange,
  diffInventory,
  inventoryFields,
  inventorySignature,
  listValuesSignature,
  watchedSignature,
  type FieldInventory,
} from './field-inventory';
import {
  firmwareStep,
  readFirmware,
  type FirmwareChange,
  type FirmwareRecord,
  type FirmwareSource,
} from './firmware-watch';
import {
  RegisterWatch,
  type RegisterWatchBaseline,
  type RegisterWatchUpdate,
  type ValueChange,
} from './register-watch';

/**
 * Diagnostics for one battery device: the telemetry field inventory and the
 * periodic register watch, both read-only. Lives in lib/ so the device only
 * has to forward frames and start/stop it.
 */

// The watched raw values (temperature and the like) move every poll; the
// settings store gets them at most this often. Field-name changes are
// written straight away.
export const WATCHED_WRITE_INTERVAL_MS = 60_000;
// 0.5.0: the values of the plug and meter lists (power, age) move on every
// poll too; tab Systeem shows them with their time, so every 5 minutes is
// enough and keeps the settings store from being written each minute.
export const LIST_VALUES_WRITE_INTERVAL_MS = 300_000;
// Log lines per register read, so a firmware that rewrites its whole table
// cannot flood the app log that a diagnostic report carries.
export const MAX_CHANGE_LOG_LINES = 20;

export interface DiagSession {
  readControlRegisters(
    addresses: number[]
  ): Promise<Record<string, unknown> | null>;
  readControlFields(
    names: readonly string[]
  ): Promise<ControlFieldsResult | null>;
}

export interface BatteryDiagnosticsDeps {
  store: DiagStore;
  key: string;
  name: () => string;
  scheduler: Scheduler;
  // The device's current session, or null between leases (repair probe):
  // a read then does nothing rather than dialling the battery.
  session: () => DiagSession | null;
  loadBaseline: () => RegisterWatchBaseline | null;
  saveBaseline: (baseline: RegisterWatchBaseline) => Promise<void>;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  initialDelayMs?: number;
  // Register changes to the database as well (0.2.0); optional so the
  // diagnostics run the same without it.
  onChanges?: (changes: readonly ValueChange[]) => void;
  // 0.5.2: the battery's schedules, read by the app itself (hourly and
  // after midnight, control-watch.ts) and kept in the database; off
  // unless given. 0.6.1: with the battery tile, which sets how often.
  controlWatch?: Pick<
    ControlWatchDeps,
    'session' | 'database' | 'timeZone' | 'tile' | 'liveSteers'
  >;
}

/** 0.5.6: the stored serial counters change at most this often. */
export const SERIAL_ECHO_WRITE_INTERVAL_MS = 60_000;
/** 0.6.7: and so do the counts of the battery's own stale answers. */
export const OWN_STALE_WRITE_INTERVAL_MS = 60_000;

function sameSerialEcho(a: SerialEchoStatus, b: SerialEchoStatus): boolean {
  return (
    a.strays === b.strays &&
    a.lapses === b.lapses &&
    a.echoing === b.echoing &&
    a.seen.length === b.seen.length &&
    a.seen.every((kind, i) => kind === b.seen[i])
  );
}

function formatChange(change: ValueChange): string {
  const show = (value: string | null): string =>
    value === null ? '(absent)' : JSON.stringify(value);
  return `${change.source} ${change.key}: ${show(change.from)} -> ${show(change.to)}`;
}

export class BatteryDiagnostics {
  private readonly deps: BatteryDiagnosticsDeps;
  private readonly watch: RegisterWatch;
  private unsubscribeConfig: (() => void) | null = null;
  private lastInventory: FieldInventory | null = null;
  private lastSignature: string | null = null;
  private lastWatchedSignature: string | null = null;
  private lastWatchedWriteMs = 0;
  private lastValuesSignature: string | null = null;
  private lastValuesWriteMs = 0;
  private changedAt: string | null = null;
  // 0.5.6: the serial rule's counters as last stored, when that
  // was, and since when they count (a new client starts at zero).
  private lastSerialEcho: SerialEchoStatus | null = null;
  private lastSerialEchoWriteMs = 0;
  private serialEchoSince: string | null = null;
  // 0.6.7: as above, for the answers the battery itself called stale.
  private lastOwnStale: OwnStaleStats | null = null;
  private lastOwnStaleWriteMs = 0;
  private ownStaleSince: string | null = null;
  // 0.6.7: the firmware as stored; undefined until it was read back once.
  private firmware: FirmwareRecord | null | undefined = undefined;
  // Set on device deletion. A read still in flight then must not write the
  // device back onto the Data page, nor its baseline into a deleted store.
  private removed = false;
  private readonly schedules: ControlWatch | null;
  // 0.6.7: the last command as stored (undefined: not read from it yet).
  private command: CommandDiag | null | undefined = undefined;

  constructor(deps: BatteryDiagnosticsDeps) {
    this.deps = deps;
    this.schedules = deps.controlWatch
      ? new ControlWatch({
          ...deps.controlWatch,
          key: deps.key,
          scheduler: deps.scheduler,
          store: deps.store,
          log: deps.log,
          error: deps.error,
        })
      : null;
    this.watch = new RegisterWatch({
      readRegisters: async addresses => {
        const session = deps.session();
        return session === null
          ? null
          : session.readControlRegisters(addresses);
      },
      readFields: async names => {
        const session = deps.session();
        return session === null ? null : session.readControlFields(names);
      },
      scheduler: deps.scheduler,
      config: () => deps.store.config(),
      baseline: deps.loadBaseline(),
      initialDelayMs: deps.initialDelayMs,
      onUpdate: update => this.handleWatchUpdate(update),
      onError: error =>
        deps.error('Register watch failed:', describeError(error)),
    });
  }

  start(): void {
    this.unsubscribeConfig = this.deps.store.onConfigChange(() =>
      this.watch.reschedule()
    );
    this.watch.start();
    this.schedules?.start();
  }

  stop(): void {
    this.unsubscribeConfig?.();
    this.unsubscribeConfig = null;
    this.watch.stop();
    this.schedules?.stop();
  }

  /** On device deletion: stop and drop this device from the Data page. */
  remove(): void {
    this.removed = true;
    this.stop();
    try {
      this.deps.store.removeDevice(this.deps.key);
    } catch (error) {
      this.deps.error('Could not remove diagnostics:', describeError(error));
    }
  }

  /** One register read now, outside the schedule (tests, a future button). */
  readNow(): Promise<void> {
    return this.watch.readNow();
  }

  /**
   * 0.5.6: the serial rule's counters of the session's client, on
   * every snapshot. Stored only when they changed, the first time at once
   * and then at most once a minute; a client that starts again (counters
   * back to zero) starts a new "since". Read-only; never throws.
   */
  observeSerialEcho(status: SerialEchoStatus | null): void {
    if (this.removed || status === null) return;
    try {
      const last = this.lastSerialEcho;
      if (last !== null && sameSerialEcho(last, status)) return;
      const nowMs = this.deps.scheduler.now();
      if (
        last !== null &&
        nowMs - this.lastSerialEchoWriteMs < SERIAL_ECHO_WRITE_INTERVAL_MS
      ) {
        return;
      }
      const restarted =
        last === null ||
        status.strays < last.strays ||
        status.lapses < last.lapses ||
        !last.seen.every(kind => status.seen.includes(kind));
      const at = new Date(nowMs).toISOString();
      if (restarted || this.serialEchoSince === null) this.serialEchoSince = at;
      this.deps.store.updateDevice(
        this.deps.key,
        this.deps.name(),
        {
          serialEcho: {
            seen: [...status.seen],
            strays: status.strays,
            lapses: status.lapses,
            echoing: status.echoing,
            since: this.serialEchoSince,
            at,
          },
        },
        () => nowMs
      );
      this.lastSerialEcho = { ...status, seen: [...status.seen] };
      this.lastSerialEchoWriteMs = nowMs;
    } catch (error) {
      this.deps.error('Serial echo status failed:', describeError(error));
    }
  }

  /**
   * 0.6.7: how often the battery called its own answer stale, on every
   * snapshot; stored as the counters above. Never throws.
   */
  observeOwnStale(stats: OwnStaleStats | null): void {
    if (this.removed || stats === null) return;
    try {
      const last = this.lastOwnStale;
      if (
        last !== null &&
        last.reported === stats.reported &&
        last.total === stats.total &&
        last.maxAgeMs === stats.maxAgeMs &&
        last.streak > 0 === stats.streak > 0
      ) {
        return;
      }
      const nowMs = this.deps.scheduler.now();
      if (
        last !== null &&
        nowMs - this.lastOwnStaleWriteMs < OWN_STALE_WRITE_INTERVAL_MS
      ) {
        return;
      }
      // A new session counts from zero.
      if (last === null || stats.total < last.total) {
        this.ownStaleSince = new Date(nowMs).toISOString();
      }
      this.deps.store.updateDevice(
        this.deps.key,
        this.deps.name(),
        {
          ownStale: {
            reported: stats.reported,
            now: stats.streak > 0,
            total: stats.total,
            lastAt:
              stats.lastAtMs === null
                ? null
                : new Date(stats.lastAtMs).toISOString(),
            lastReason: stats.lastReason,
            maxAgeMs: stats.maxAgeMs,
            since: this.ownStaleSince ?? new Date(nowMs).toISOString(),
          },
        },
        () => nowMs
      );
      this.lastOwnStale = stats;
      this.lastOwnStaleWriteMs = nowMs;
    } catch (error) {
      this.deps.error('Stale answer count failed:', describeError(error));
    }
  }

  /**
   * 0.6.7: a firmware version the battery gave, on every snapshot; stored
   * when it is new. Returns the change to tell the user, once; null for the
   * first version seen and when nothing changed. Never throws.
   */
  observeFirmware(
    version: unknown,
    source: FirmwareSource
  ): FirmwareChange | null {
    if (this.removed) return null;
    try {
      if (this.firmware === undefined) {
        this.firmware = readFirmware(
          this.deps.store.devices()[this.deps.key]?.firmware
        );
      }
      const nowMs = this.deps.scheduler.now();
      const { record, change } = firmwareStep(
        this.firmware,
        version,
        source,
        new Date(nowMs).toISOString()
      );
      if (record === null) return null;
      this.deps.store.updateDevice(
        this.deps.key,
        this.deps.name(),
        { firmware: record },
        () => nowMs
      );
      this.firmware = record;
      return change;
    } catch (error) {
      this.deps.error('Firmware watch failed:', describeError(error));
      return null;
    }
  }

  /**
   * 0.6.7: a check of the last command (session event `check`), for tab
   * Systeem. Returns the record when it is worth a message (the caller
   * tells), else null. `steers`: Live steers. Never throws.
   */
  observeCommand(check: CommandCheck, steers: boolean): CommandDiag | null {
    if (this.removed) return null;
    const { store, key, name, scheduler } = this.deps;
    let told: CommandDiag | null = null;
    try {
      if (this.command === undefined) {
        this.command = readCommandDiag(store.devices()[key]?.command);
      }
      const now = scheduler.now();
      const step = commandStep(this.command, check, steers, now);
      if (step.tell) told = step.diag;
      if (step.store) {
        // Kept here first: a store that fails neither loses nor repeats the
        // message.
        this.command = step.diag;
        store.updateDevice(key, name(), { command: step.diag }, () => now);
      }
    } catch (error) {
      this.deps.error('Command check failed:', describeError(error));
    }
    return told;
  }

  /**
   * 0.7.1: what became of an own order that was not followed, for Help, System;
   * null: nothing is known of it any more (other firmware, another choice).
   * Never throws.
   */
  observeBase(base: Omit<BaseDiag, 'at'> | null): void {
    if (this.removed) return;
    const { store, key, name, scheduler } = this.deps;
    try {
      const now = scheduler.now();
      const at = new Date(now).toISOString();
      const record = base === null ? null : { ...base, at };
      store.updateDevice(key, name(), { base: record }, () => now);
    } catch (error) {
      this.deps.error('Order watch not kept:', describeError(error));
    }
  }

  /**
   * Called with the last accepted raw EnergyParameter frame on every
   * snapshot. Cheap when nothing changed; never throws.
   */
  observeFrame(raw: Record<string, unknown> | null): void {
    if (this.removed) return;
    // 0.5.2: is the session up, so the schedule reads may run (never throws).
    this.schedules?.observe();
    try {
      const inventory = inventoryFields(raw);
      if (inventory === null) return;
      const nowMs = this.deps.scheduler.now();
      const signature = inventorySignature(inventory);
      const watched = watchedSignature(inventory);
      const values = listValuesSignature(inventory);

      if (signature !== this.lastSignature) {
        this.deps.log(
          describeInventoryChange(diffInventory(this.lastInventory, inventory))
        );
        if (Object.keys(inventory.watched).length > 0) {
          this.deps.log(
            `watched telemetry fields (raw, unit unknown): ${JSON.stringify(inventory.watched)}`
          );
        }
        this.changedAt = new Date(nowMs).toISOString();
        this.writeInventory(inventory, nowMs);
      } else if (
        watched !== this.lastWatchedSignature &&
        nowMs - this.lastWatchedWriteMs >= WATCHED_WRITE_INTERVAL_MS
      ) {
        this.writeInventory(inventory, nowMs);
      } else if (
        values !== this.lastValuesSignature &&
        nowMs - this.lastValuesWriteMs >= LIST_VALUES_WRITE_INTERVAL_MS
      ) {
        this.writeInventory(inventory, nowMs);
      }
      this.lastInventory = inventory;
      this.lastSignature = signature;
    } catch (error) {
      this.deps.error('Field inventory failed:', describeError(error));
    }
  }

  private writeInventory(inventory: FieldInventory, nowMs: number): void {
    this.deps.store.updateDevice(
      this.deps.key,
      this.deps.name(),
      {
        inventory: {
          ...inventory,
          changedAt: this.changedAt ?? new Date(nowMs).toISOString(),
          ...(inventory.listValues
            ? { valuesAt: new Date(nowMs).toISOString() }
            : {}),
        },
      },
      () => nowMs
    );
    this.lastWatchedSignature = watchedSignature(inventory);
    this.lastWatchedWriteMs = nowMs;
    this.lastValuesSignature = listValuesSignature(inventory);
    this.lastValuesWriteMs = nowMs;
  }

  /**
   * 0.5.0: the last read of the control settings (diagnostics
   * button), for tab Systeem. Already masked; never throws.
   * 0.6.1: also into the schedule history (the watch's `ingest`): the
   * same request, so nothing extra is sent. The read is made just before
   * this call, so its time until now is its answer time.
   */
  recordControlSettings(read: ControlSettingsRead): void {
    if (this.removed) return;
    const startMs = Date.parse(read.at);
    this.schedules?.ingest(
      read,
      Number.isFinite(startMs) ? this.deps.scheduler.now() - startMs : 0
    );
    try {
      this.deps.store.updateDevice(
        this.deps.key,
        this.deps.name(),
        { controlSettings: read },
        () => this.deps.scheduler.now()
      );
    } catch (error) {
      this.deps.error(
        'Could not store the control settings:',
        describeError(error)
      );
    }
  }

  /**
   * 0.6.6: the moment the button just measured and the switches it read,
   * for tab Systeem. Never throws.
   */
  recordMoment(moment: ControlMoment, switches: SwitchRead | null): void {
    if (this.removed) return;
    try {
      this.deps.store.addMoment(
        this.deps.key,
        this.deps.name(),
        moment,
        switches,
        () => this.deps.scheduler.now()
      );
    } catch (error) {
      this.deps.error(
        'Could not keep the measuring moment:',
        describeError(error)
      );
    }
  }

  /**
   * 0.5.0: the dump the button just wrote to the log, kept for the
   * export on tab Systeem (redacted again, bounded in size). `ids` are the
   * serials that may stand in the device name (its data id, the battery's
   * own serial): the file name leaves them out. Never throws.
   */
  recordDump(dump: unknown, ids: readonly unknown[]): void {
    if (this.removed) return;
    try {
      const nowMs = this.deps.scheduler.now();
      const name = this.deps.name();
      this.deps.store.setDump(
        this.deps.key,
        name,
        storedDump(dump, { at: new Date(nowMs).toISOString(), name, ids }),
        () => nowMs
      );
    } catch (error) {
      this.deps.error(
        'Could not keep the diagnostics for the export:',
        describeError(error)
      );
    }
  }

  private async handleWatchUpdate(update: RegisterWatchUpdate): Promise<void> {
    if (this.removed) return;
    const { state, newChanges } = update;
    if (newChanges.length > 0 && this.deps.onChanges) {
      try {
        this.deps.onChanges(newChanges);
      } catch (error) {
        this.deps.error(
          'Register changes to database failed:',
          describeError(error)
        );
      }
    }
    const shown = newChanges.slice(0, MAX_CHANGE_LOG_LINES);
    for (const change of shown)
      this.deps.log(`changed: ${formatChange(change)}`);
    if (newChanges.length > shown.length) {
      this.deps.log(
        `changed: ... and ${newChanges.length - shown.length} more`
      );
    }
    if (state.registers.ok === false) {
      this.deps.log(
        `register watch: no registers read (${state.registers.error})`
      );
    }
    if (state.fields.enabled && state.fields.ok === false) {
      this.deps.log(
        `register watch: named fields not read (${state.fields.error})`
      );
    }
    this.deps.store.updateDevice(this.deps.key, this.deps.name(), {
      registerWatch: state,
    });
    if (update.baselineChanged) {
      await this.deps.saveBaseline(update.baseline);
    }
  }
}
