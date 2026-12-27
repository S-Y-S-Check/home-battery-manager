import { minuteStart, quarterStart, toEpochS } from '../db/time';
import type { ContextRow, RawRow, SignalKind, Storage } from '../db/types';
import { memProbe } from '../diag/mem-probe';
import { describeError } from '../logger';
import { APP_NAME } from '../app-name';
import type { Scheduler, SchedulerHandle } from '../session';
import type { DeviceSnapshot } from '../webapi/devices';
import { signalKind } from '../webapi/devices';
import { batteryState, STATE_KEY } from './battery-state';
import type { Selection } from './selection';

/**
 * Once a minute: read the selected devices from Homey, write what changed.
 *
 * Writing rules (so a quarter can be summarised on its own, see
 * summarize.ts):
 *  - a value is written when it differs from the last written value, and
 *    always at the first recorded minute of each quarter ("heartbeat");
 *  - an unknown value (device unavailable, read failed, capability gone)
 *    is written once as null;
 *  - a signal that is no longer selected gets one null and is then left;
 *  - text values (modes, states) go to the context table on change only;
 *    so does what the battery of the app is on (`battery-state.ts`).
 *
 * Reads only: the device reader is the read-only Web API client.
 */

/** Text values that change every poll and are not worth keeping (0.3.5). */
export const HEARTBEAT_CAPS: ReadonlySet<string> = new Set([
  'battery_last_update',
]);

export const DEFAULT_TICK_OFFSET_MS = 5_000;
/** P20: the problem of a device Homey cannot reach (event device_problem). */
export const UNAVAILABLE = 'unavailable in Homey';
/** 0.7.1: of one that was removed, or that the app may no longer see. */
export const GONE = 'device not found';
export const MAX_RECENT_ERRORS = 20;

export interface InternalSample {
  // Signal name below "app/", e.g. "heap_used_mb".
  name: string;
  title: string;
  units: string | null;
  value: number | null;
}

export interface LastValue {
  key: string;
  deviceName: string;
  title: string;
  units: string | null;
  value: number | string | null;
  at: number;
}

export interface MinuteReport {
  ts: number;
  ok: number;
  failed: number;
  written: number;
  durationMs: number;
}

export interface RecorderErrorEntry {
  at: number;
  deviceId: string;
  deviceName: string;
  error: string;
}

export interface RecorderDeps {
  storage: Storage;
  readDevice: (id: string) => Promise<DeviceSnapshot | null>;
  selection: () => Selection;
  enabled: () => boolean;
  internal?: () => InternalSample[];
  scheduler: Scheduler;
  onMinute?: (report: MinuteReport) => void;
  // Runs at the start of each minute, inside it: work that changes the
  // database (a merge) cannot overlap a minute this way. Errors are logged.
  beforeMinute?: () => Promise<void>;
  onDeviceProblem?: (entry: RecorderErrorEntry, recovered: boolean) => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  tickOffsetMs?: number;
}

interface Written {
  value: number | null;
  quarter: number;
}

function sameValue(a: number | null, b: number | null): boolean {
  return (
    a === b || (a !== null && b !== null && Number.isNaN(a) && Number.isNaN(b))
  );
}

function toNumber(value: unknown, kind: SignalKind): number | null {
  if (kind === 'bool') {
    return typeof value === 'boolean' ? (value ? 1 : 0) : null;
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export class Recorder {
  private readonly deps: RecorderDeps;
  private timer: SchedulerHandle | null = null;
  private running = false;
  private current: Promise<MinuteReport | null> | null = null;
  private stopped = true;
  // Per signal id: what was last written, for the change rule.
  private readonly written = new Map<number, Written>();
  // Per signal key: id and kind once known.
  private readonly signals = new Map<
    string,
    { id: number; kind: SignalKind }
  >();
  // Per "<device>/<capability>" text value last written to context.
  private readonly texts = new Map<string, string | null>();
  private readonly failing = new Map<string, RecorderErrorEntry>();
  readonly lastValues = new Map<string, LastValue>();
  readonly recentErrors: RecorderErrorEntry[] = [];
  lastReport: MinuteReport | null = null;
  /** 0.6.9: the last minute in which at least one device was read. */
  lastGoodTs: number | null = null;
  /** 0.6.9: when recording was last seen switched off (ms). */
  offMs: number | null = null;
  skipped = 0;
  rowsWritten = 0;

  constructor(deps: RecorderDeps) {
    this.deps = deps;
  }

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.scheduler.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.stopped) return;
    const offset = this.deps.tickOffsetMs ?? DEFAULT_TICK_OFFSET_MS;
    const now = this.deps.scheduler.now();
    const next = (minuteStart(toEpochS(now)) + 60) * 1000 + offset;
    this.timer = this.deps.scheduler.setTimeout(
      () => {
        this.timer = null;
        void memProbe
          .runAsync('database · minuut', () => this.tick())
          .finally(() => this.schedule());
      },
      Math.max(1_000, next - now)
    );
  }

  /**
   * Resolves once no minute is being recorded. Work that changes the
   * database under the recorder (a merge) runs right after this, in the
   * same synchronous stretch, so no minute can start in between.
   */
  async idle(): Promise<void> {
    while (this.current !== null) await this.current;
  }

  /**
   * Drops what the recorder remembers about these signals (after a merge
   * removed or changed them), so the next minute writes their value anew
   * instead of a null for a signal that no longer exists.
   */
  forget(keys: readonly string[]): void {
    for (const key of keys) {
      const known = this.signals.get(key);
      if (known) this.written.delete(known.id);
      this.signals.delete(key);
      this.texts.delete(key);
      this.lastValues.delete(key);
    }
  }

  /** One minute now. Exposed for tests; the schedule calls it too. */
  async tick(): Promise<MinuteReport | null> {
    if (this.running) {
      this.skipped += 1;
      return null;
    }
    if (!this.deps.enabled()) {
      this.offMs = this.deps.scheduler.now();
      return null;
    }
    const run = this.runMinute();
    this.current = run;
    try {
      return await run;
    } finally {
      this.current = null;
    }
  }

  private async runMinute(): Promise<MinuteReport | null> {
    this.running = true;
    const started = this.deps.scheduler.now();
    try {
      if (this.deps.beforeMinute) {
        try {
          await this.deps.beforeMinute();
        } catch (error) {
          this.deps.error('Before-minute step failed:', describeError(error));
        }
      }
      const report = await this.record(minuteStart(toEpochS(started)), started);
      this.lastReport = report;
      // A minute in which every device failed is no recording.
      if (report.ok > 0 || report.failed === 0) this.lastGoodTs = report.ts;
      this.deps.onMinute?.(report);
      return report;
    } catch (error) {
      this.deps.error('Recorder minute failed:', describeError(error));
      return null;
    } finally {
      this.running = false;
    }
  }

  private signalId(
    key: string,
    def: {
      deviceId: string;
      capability: string;
      deviceName: string;
      title: string;
      units: string | null;
      kind: SignalKind;
    },
    ts: number
  ): number {
    const id = this.deps.storage.ensureSignal({ key, ...def }, ts);
    this.signals.set(key, { id, kind: def.kind });
    return id;
  }

  // `pending` is applied to `written` only once the minute is stored: a
  // failed write must not make the next minute skip a value as unchanged.
  private push(
    rows: RawRow[],
    pending: Map<number, Written>,
    id: number,
    ts: number,
    value: number | null
  ): void {
    const quarter = quarterStart(ts);
    const before = this.written.get(id);
    if (
      !before ||
      before.quarter !== quarter ||
      !sameValue(before.value, value)
    ) {
      rows.push({ signalId: id, ts, value });
    }
    pending.set(id, { value, quarter });
  }

  private noteProblem(
    deviceId: string,
    deviceName: string,
    error: string,
    at: number
  ): void {
    const was = this.failing.get(deviceId)?.error ?? UNAVAILABLE;
    // 0.7.1: gone stays gone: once, or it fills the list of read errors in
    // twenty minutes and nothing else can be seen there.
    if (error === GONE && was === GONE) return;
    const entry: RecorderErrorEntry = { at, deviceId, deviceName, error };
    this.recentErrors.push(entry);
    while (this.recentErrors.length > MAX_RECENT_ERRORS)
      this.recentErrors.shift();
    // P20: a read error after "unavailable" is a new problem; gone always is.
    if (was === UNAVAILABLE || error === GONE) {
      this.failing.set(deviceId, entry);
      this.deps.onDeviceProblem?.(entry, false);
    }
  }

  /**
   * P20: Homey calls the device unavailable. Told once (event
   * device_problem), until it is readable again; not in the list of read
   * errors, which it would fill every minute.
   */
  private noteUnavailable(
    deviceId: string,
    deviceName: string,
    at: number
  ): void {
    if (this.failing.has(deviceId)) return;
    const entry: RecorderErrorEntry = {
      at,
      deviceId,
      deviceName,
      error: UNAVAILABLE,
    };
    this.failing.set(deviceId, entry);
    this.deps.onDeviceProblem?.(entry, false);
  }

  /**
   * 0.7.1: how a device that cannot be read was called when it was recorded
   * last: one with a role and without a tick has only its id in the selection.
   */
  private lastName(deviceId: string, chosen: string): string {
    if (chosen !== deviceId) return chosen;
    const known = this.deps.storage
      .listSignals()
      .find(s => s.deviceId === deviceId);
    return known?.deviceName ?? chosen;
  }

  private noteRecovered(
    deviceId: string,
    deviceName: string,
    at: number
  ): void {
    const was = this.failing.get(deviceId);
    if (!was) return;
    this.failing.delete(deviceId);
    this.deps.onDeviceProblem?.({ ...was, at, deviceName }, true);
  }

  private async record(ts: number, startedMs: number): Promise<MinuteReport> {
    const selection = this.deps.selection();
    const rows: RawRow[] = [];
    const context: ContextRow[] = [];
    const pending = new Map<number, Written>();
    const pendingTexts = new Map<string, string | null>();
    let ok = 0;
    let failed = 0;

    for (const [deviceId, chosen] of Object.entries(selection.devices)) {
      let device: DeviceSnapshot | null = null;
      let problem: string | null = null;
      try {
        device = await this.deps.readDevice(deviceId);
        if (device === null) problem = GONE;
      } catch (error) {
        problem = describeError(error);
      }
      const deviceName = device?.name ?? this.lastName(deviceId, chosen.name);
      if (problem !== null) {
        failed += 1;
        this.noteProblem(deviceId, deviceName, problem, ts);
      } else if (device !== null && !device.available) {
        // P20: read fine, but Homey cannot reach it: one event, no error.
        ok += 1;
        this.noteUnavailable(deviceId, deviceName, ts);
      } else {
        ok += 1;
        this.noteRecovered(deviceId, deviceName, ts);
      }

      // 0.7.1: what the battery is on, in a word, when that changes.
      const stateKey = `${deviceId}/${STATE_KEY}`;
      const state = batteryState(device);
      if (state !== undefined || this.texts.has(stateKey)) {
        const value = state ?? null;
        if (!this.texts.has(stateKey) || this.texts.get(stateKey) !== value) {
          const source = `device:${deviceId}`;
          context.push({ ts, source, key: STATE_KEY, value });
        }
        pendingTexts.set(stateKey, value);
      }

      for (const capId of chosen.caps) {
        const key = `${deviceId}/${capId}`;
        const cap = device?.capabilities[capId];
        const usable = device !== null && device.available && cap !== undefined;
        const kind = cap ? signalKind(capId, cap.type, cap.units) : null;

        if (kind === 'text') {
          // 0.3.5: this app's own heartbeat (a time stamp that changes every
          // poll) is shown, never kept: it was 2 × 1 440 context rows a day
          // that every read of the context had to wade through.
          const heartbeat = HEARTBEAT_CAPS.has(capId);
          const value =
            usable && typeof cap?.value === 'string'
              ? cap.value.slice(0, 500)
              : null;
          if (
            !heartbeat &&
            (!this.texts.has(key) || this.texts.get(key) !== value)
          ) {
            context.push({
              ts,
              source: `device:${deviceId}`,
              key: capId,
              value,
            });
          }
          pendingTexts.set(key, value);
          this.lastValues.set(key, {
            key,
            deviceName,
            title: cap?.title ?? capId,
            units: null,
            value,
            at: ts,
          });
          continue;
        }

        let id: number;
        let signalKindKnown: SignalKind;
        if (cap && kind !== null) {
          id = this.signalId(
            key,
            {
              deviceId,
              capability: capId,
              deviceName,
              title: cap.title,
              units: cap.units,
              kind,
            },
            ts
          );
          signalKindKnown = kind;
        } else {
          // Not readable now; if it was recorded before, mark it unknown.
          const known = this.signals.get(key);
          if (!known) continue;
          id = known.id;
          signalKindKnown = known.kind;
        }
        const value = usable ? toNumber(cap?.value, signalKindKnown) : null;
        this.push(rows, pending, id, ts, value);
        this.lastValues.set(key, {
          key,
          deviceName,
          title: cap?.title ?? capId,
          units: cap?.units ?? null,
          value,
          at: ts,
        });
      }
    }

    for (const sample of this.deps.internal?.() ?? []) {
      const key = `app/${sample.name}`;
      const id = this.signalId(
        key,
        {
          deviceId: 'app',
          capability: sample.name,
          deviceName: APP_NAME.nl,
          title: sample.title,
          units: sample.units,
          kind: 'gauge',
        },
        ts
      );
      this.push(rows, pending, id, ts, sample.value);
      this.lastValues.set(key, {
        key,
        deviceName: 'app',
        title: sample.title,
        units: sample.units,
        value: sample.value,
        at: ts,
      });
    }

    // Deselected or vanished: one null, then the signal is left alone.
    for (const [id, before] of this.written) {
      if (pending.has(id)) continue;
      if (before.value !== null) rows.push({ signalId: id, ts, value: null });
    }

    this.deps.storage.writeMinute({ ts, ok, failed }, rows);
    if (context.length > 0) this.deps.storage.writeContext(context);

    // Stored: now the change rule may rely on it.
    this.written.clear();
    for (const [id, w] of pending) this.written.set(id, w);
    this.texts.clear();
    for (const [key, value] of pendingTexts) this.texts.set(key, value);
    for (const key of [...this.lastValues.keys()]) {
      const slash = key.indexOf('/');
      const deviceId = key.slice(0, slash);
      const capId = key.slice(slash + 1);
      if (deviceId === 'app') continue;
      if (!selection.devices[deviceId]?.caps.includes(capId)) {
        this.lastValues.delete(key);
      }
    }
    this.rowsWritten += rows.length;
    return {
      ts,
      ok,
      failed,
      written: rows.length,
      durationMs: this.deps.scheduler.now() - startedMs,
    };
  }
}
