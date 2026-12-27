import type { InsightsRow, SignalRow, Storage } from '../db/types';
import { memProbe } from '../diag/mem-probe';
import { describeError } from '../logger';
import type { Scheduler, SchedulerHandle } from '../session';
import { WebApiError } from '../webapi/homey-web-api';
import { RENAMED_CAPABILITIES } from '../homey/capability-rename';
import type { Selection } from './selection';

/**
 * Filling in history from Homey Insights (0.2.4; owner, 03-12: all
 * recorded values, as far back as useful).
 *
 * Measured 03-12 on the owner's Homey (connector, P1 meter): `last14Days` gives
 * blocks of an hour, `thisYear` and `lastYear` (calendar years) blocks of
 * 6 hours; values start 13-09-2026. The value is Homey's average over the
 * block, also for counters, so it goes into a table of its own and never
 * into raw or the summaries; and only for the time before the app's own
 * recording of that value began (signal.firstSeen).
 *
 * Athom documents the log list (an object of logs with id, ownerUri,
 * ownerId, type, units) but not the shape of the entries answer. The
 * parser accepts the likely forms and stops the whole run, with the
 * fields it did find, rather than store something it did not understand.
 *
 * Read-only: GET requests through the Web API client, one at a time with a
 * pause in between. Values that are done are remembered (meta), so a
 * restart continues where it stopped and newly ticked values are filled
 * in on the next start. 0.4.27: after a change of the ticks the
 * service starts another run, so their history comes within minutes.
 */

export const HOURLY_RESOLUTION = 'last14Days';
export const THIS_YEAR_RESOLUTION = 'thisYear';
export const LAST_YEAR_RESOLUTION = 'lastYear';
export const DONE_META_KEY = 'insights_backfill_done';
export const START_DELAY_MS = 3 * 60_000;
export const PAUSE_MS = 2_000;
// 0.2.5: values found without a log, checked again on every start (a
// fallback may find one later), and logs of replaced devices done.
export const NO_LOG_META_KEY = 'insights_backfill_nolog';
export const REPLACED_DONE_META_KEY = 'insights_backfill_replaced_done';

/** A device whose recorded values were merged into another (0.2.3). */
export interface DeviceMerge {
  from: string;
  to: string;
}

export interface InsightsSource {
  getInsightLogs(): Promise<unknown>;
  getInsightEntries(
    uri: string,
    id: string,
    resolution: string
  ): Promise<unknown>;
}

export interface LogRef {
  deviceId: string;
  capability: string;
  uri: string;
  // The log's own id, e.g. "homey:device:<id>:meter_power".
  fullId: string;
}

export interface Block {
  ts: number;
  value: number;
}

export interface ParsedEntries {
  // False when the answer had no recognisable list of entries.
  recognised: boolean;
  // Every entry's start in epoch seconds, known values or not.
  times: number[];
  blocks: Block[];
  // Block length in seconds, from the spacing of the entries.
  res: number | null;
}

export type BackfillState =
  'waiting' | 'running' | 'done' | 'stopped' | 'problem';

export interface BackfillStatus {
  state: BackfillState;
  startsAt: number | null;
  total: number;
  done: number;
  noLog: number;
  /**
   * 0.4.27: which values those are, one line per device
   * ("P1-meter: Frequentie, Spanningsdips").
   */
  noLogNames: string[];
  failed: number;
  rows: number;
  requests: number;
  current: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
  // Set when an answer from Homey was not understood; the run stops.
  problem: string | null;
  // Blocks that came from the Insights of a replaced device (0.2.5).
  fromReplaced: number;
}

export interface BackfillDeps {
  storage: Storage;
  source: () => InsightsSource;
  selection: () => Selection;
  scheduler: Scheduler;
  event: (kind: string, text: string, data?: unknown) => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  // Devices merged into another on the Record tab: their Insights go to
  // the device that replaced them. Empty when nothing was merged.
  merges?: () => DeviceMerge[];
  /** 0.4.27: a run ended (not when stopped), with the blocks it wrote. */
  finished?: (rows: number) => void;
  pauseMs?: number;
}

/** One log to fetch, and the recorded value its blocks belong to. */
interface Task {
  // Key in the done list: the value's own key, or "replaced:<log>".
  doneKey: string;
  replaced: boolean;
  signal: SignalRow;
  log: LogRef;
}

/**
 * The log for a recorded value. Homey logs a device's `measure_power` as
 * `energy_power` (measured 03-12: P1 1235.4 W own vs 1233.0 W Insights,
 * S2400 891.1 W vs 904.4 W, same sign), so that is the fallback.
 */
export function logFor(
  logs: ReadonlyMap<string, LogRef>,
  deviceId: string,
  capability: string
): LogRef | undefined {
  return (
    logs.get(`${deviceId}/${capability}`) ??
    (capability === 'measure_power'
      ? logs.get(`${deviceId}/energy_power`)
      : undefined)
  );
}

/**
 * Which recorded capability a replaced device's log belongs to: renamed
 * ids (aecc_min_soc → battery_min_soc) and energy_power → measure_power.
 */
export function replacedCapability(
  capability: string,
  hasOwnPowerLog: boolean
): string | null {
  for (const [oldId, newId] of RENAMED_CAPABILITIES) {
    if (capability === oldId) return newId;
  }
  if (capability === 'energy_power') {
    return hasOwnPowerLog ? null : 'measure_power';
  }
  return capability;
}

// Names kept for the page: a list of hundreds helps nobody.
export const MAX_NO_LOG_NAMES = 60;

/** One line per device with the titles of its values, at most `max`. */
export function namesByDevice(
  values: ReadonlyArray<{ deviceName: string; title: string }>,
  max = MAX_NO_LOG_NAMES
): string[] {
  const byDevice = new Map<string, string[]>();
  for (const v of values.slice(0, max)) {
    const titles = byDevice.get(v.deviceName) ?? [];
    titles.push(v.title);
    byDevice.set(v.deviceName, titles);
  }
  const lines = [...byDevice]
    .map(([name, titles]) => `${name}: ${titles.join(', ')}`)
    .sort((a, b) => a.localeCompare(b));
  if (values.length > max) lines.push(`… + ${values.length - max}`);
  return lines;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const DEVICE_URI = /^homey:device:([0-9A-Za-z-]{1,64})$/;
const DEVICE_LOG_ID =
  /^homey:device:([0-9A-Za-z-]{1,64}):([0-9A-Za-z_.-]{1,80})$/;

/** Device logs by "<deviceId>/<capability>", from GET /insights/log. */
export function parseInsightLogs(raw: unknown): Map<string, LogRef> {
  const list = Array.isArray(raw) ? raw : isObj(raw) ? Object.values(raw) : [];
  const logs = new Map<string, LogRef>();
  for (const item of list) {
    if (!isObj(item)) continue;
    const fullId = text(item.id);
    let deviceId: string | null = null;
    let capability: string | null = null;
    const owner = DEVICE_URI.exec(text(item.ownerUri) ?? text(item.uri) ?? '');
    const ownerId = text(item.ownerId);
    if (owner && ownerId && /^[0-9A-Za-z_.-]{1,80}$/.test(ownerId)) {
      deviceId = owner[1] ?? null;
      capability = ownerId;
    } else if (fullId) {
      const m = DEVICE_LOG_ID.exec(fullId);
      if (m) {
        deviceId = m[1] ?? null;
        capability = m[2] ?? null;
      }
    }
    if (!deviceId || !capability) continue;
    logs.set(`${deviceId}/${capability}`, {
      deviceId,
      capability,
      uri: `homey:device:${deviceId}`,
      fullId: fullId ?? `homey:device:${deviceId}:${capability}`,
    });
  }
  return logs;
}

function toMs(value: unknown): number | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Milliseconds since 1970 are far above 1e12, seconds far below.
    return value > 1e12 ? value : value * 1000;
  }
  return null;
}

function toValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return null;
}

/** The entries of one log, in the forms Homey is likely to answer with. */
export function parseEntries(raw: unknown): ParsedEntries {
  const list = Array.isArray(raw)
    ? raw
    : isObj(raw) && Array.isArray(raw.values)
      ? raw.values
      : isObj(raw) && Array.isArray(raw.entries)
        ? raw.entries
        : null;
  if (list === null) {
    return { recognised: false, times: [], blocks: [], res: null };
  }
  const times: number[] = [];
  const blocks: Block[] = [];
  for (const entry of list) {
    if (!isObj(entry)) continue;
    const ms = toMs(entry.t ?? entry.time ?? entry.date);
    if (ms === null) continue;
    const ts = Math.floor(ms / 1000);
    times.push(ts);
    const value = toValue(entry.v ?? entry.value);
    if (value !== null) blocks.push({ ts, value });
  }
  let res: number | null = null;
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] ?? 0) - (times[i - 1] ?? 0);
    if (gap > 0 && (res === null || gap < res)) res = gap;
  }
  return {
    recognised: list.length === 0 || times.length > 0,
    times,
    blocks,
    res,
  };
}

/** Field names of an answer, for the Data page; never the values. */
export function describeShape(raw: unknown): string {
  if (Array.isArray(raw)) {
    const first: unknown = raw[0];
    return `array(${raw.length})${isObj(first) ? ` of {${Object.keys(first).slice(0, 8).join(', ')}}` : ''}`;
  }
  if (isObj(raw)) return `{${Object.keys(raw).slice(0, 12).join(', ')}}`;
  return typeof raw;
}

class ShapeError extends Error {}

// Homey accepted the request but sent no entries at all: suspicious (a
// wrong id form may look like this), so the value is not marked done.
class EmptyError extends Error {}

// Empty answers in a row, without a single filled one, before the run
// stops: then something is wrong with the requests, not with the values.
export const MAX_EMPTY_IN_A_ROW = 10;

export class InsightsBackfill {
  private readonly deps: BackfillDeps;
  private timer: SchedulerHandle | null = null;
  private stopped = false;
  private wake: (() => void) | null = null;
  // Which path form Homey accepts for an entry request: the capability
  // (as in Athom's path /log/:uri/:id/entry) or the log's full id.
  private idForm: 'capability' | 'fullId' | null = null;
  readonly status: BackfillStatus = {
    state: 'waiting',
    startsAt: null,
    total: 0,
    done: 0,
    noLog: 0,
    noLogNames: [],
    failed: 0,
    rows: 0,
    requests: 0,
    current: null,
    startedAt: null,
    finishedAt: null,
    lastError: null,
    problem: null,
    fromReplaced: 0,
  };

  constructor(deps: BackfillDeps) {
    this.deps = deps;
  }

  start(delayMs = START_DELAY_MS): void {
    const now = this.deps.scheduler.now();
    this.status.startsAt = now + delayMs;
    this.timer = this.deps.scheduler.setTimeout(() => {
      this.timer = null;
      void this.runSafely();
    }, delayMs);
  }

  // 0.6.9: a database that is full or damaged throws here too. Nobody waits
  // for this run, so an error that got out stopped the whole app, and Live
  // with it; now the run ends with its reason on tab System.
  private async runSafely(): Promise<void> {
    try {
      await memProbe.runAsync('Insights inhalen', () => this.run());
    } catch (error) {
      try {
        this.fail(error);
      } catch {
        // The state is set; only telling it failed.
      }
    }
    try {
      if (!this.stopped) this.deps.finished?.(this.status.rows);
    } catch (error) {
      this.deps.error('After the Insights backfill:', describeError(error));
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.scheduler.clearTimeout(this.timer);
    this.timer = null;
    this.wake?.();
    if (this.status.state === 'running' || this.status.state === 'waiting') {
      this.status.state = 'stopped';
    }
  }

  private pause(): Promise<void> {
    return new Promise(resolve => {
      if (this.stopped) return resolve();
      this.wake = resolve;
      this.timer = this.deps.scheduler.setTimeout(() => {
        this.timer = null;
        this.wake = null;
        resolve();
      }, this.deps.pauseMs ?? PAUSE_MS);
    });
  }

  private readSet(key: string): Set<string> | null {
    try {
      const raw = this.deps.storage.getMeta(key);
      if (raw === null) return null;
      const list: unknown = JSON.parse(raw);
      return new Set(
        Array.isArray(list)
          ? list.filter((k): k is string => typeof k === 'string')
          : []
      );
    } catch {
      return null;
    }
  }

  private saveSet(key: string, keys: Set<string>): void {
    // 0.6.4: a run that was stopped knows an older list.
    if (this.stopped) return;
    this.deps.storage.setMeta(key, JSON.stringify([...keys]));
  }

  /**
   * Values without an Insights log. Kept since 0.2.5; on the first run of
   * 0.2.5 these are the done values without a single block (0.2.4 did not
   * keep them apart), so the power fallback gets its chance.
   */
  private noLogKeys(done: Set<string>): Set<string> {
    const kept = this.readSet(NO_LOG_META_KEY);
    if (kept !== null) return kept;
    const withBlocks = new Set(this.deps.storage.insightsSignalIds());
    const derived = new Set(
      this.deps.storage
        .listSignals()
        .filter(s => done.has(s.key) && !withBlocks.has(s.id))
        .map(s => s.key)
    );
    this.saveSet(NO_LOG_META_KEY, derived);
    return derived;
  }

  /** What to fetch this run, and which values still have no log. */
  private plan(
    logs: ReadonlyMap<string, LogRef>,
    done: Set<string>,
    noLog: Set<string>,
    replacedDone: Set<string>
  ): { tasks: Task[]; withoutLog: SignalRow[] } {
    const selection = this.deps.selection();
    const signals = this.deps.storage.listSignals();
    const tasks: Task[] = [];
    const withoutLog: SignalRow[] = [];
    for (const signal of signals) {
      if (signal.deviceId === 'app') continue;
      if (
        !selection.devices[signal.deviceId]?.caps.includes(signal.capability)
      ) {
        continue;
      }
      const isNew = !done.has(signal.key);
      if (!isNew && !noLog.has(signal.key)) continue;
      const log = logFor(logs, signal.deviceId, signal.capability);
      if (!log) {
        withoutLog.push(signal);
        if (isNew) {
          done.add(signal.key);
          noLog.add(signal.key);
        }
        continue;
      }
      tasks.push({ doneKey: signal.key, replaced: false, signal, log });
    }

    // Logs of replaced devices, for the value that continues them.
    const byKey = new Map(signals.map(s => [s.key, s]));
    for (const merge of this.deps.merges?.() ?? []) {
      const own = [...logs.values()].filter(l => l.deviceId === merge.from);
      const hasPowerLog = own.some(l => l.capability === 'measure_power');
      for (const log of own) {
        const doneKey = `replaced:${log.fullId}`;
        if (replacedDone.has(doneKey)) continue;
        const capability = replacedCapability(log.capability, hasPowerLog);
        const target =
          capability === null
            ? undefined
            : byKey.get(`${merge.to}/${capability}`);
        if (!target) continue;
        tasks.push({ doneKey, replaced: true, signal: target, log });
      }
    }
    return { tasks, withoutLog };
  }

  async run(): Promise<void> {
    if (this.stopped) return;
    const status = this.status;
    status.startedAt = this.deps.scheduler.now();
    const done = this.readSet(DONE_META_KEY) ?? new Set<string>();
    const noLog = this.noLogKeys(done);
    const replacedDone =
      this.readSet(REPLACED_DONE_META_KEY) ?? new Set<string>();

    let logs: Map<string, LogRef>;
    try {
      status.requests += 1;
      const raw = await this.deps.source().getInsightLogs();
      logs = parseInsightLogs(raw);
      // Items without a string id: not the log objects Athom documents.
      const items = Array.isArray(raw)
        ? raw
        : isObj(raw)
          ? Object.values(raw)
          : [];
      if (
        items.length > 0 &&
        !items.some(item => isObj(item) && typeof item.id === 'string')
      ) {
        throw new ShapeError(`log list not understood: ${describeShape(raw)}`);
      }
    } catch (error) {
      this.fail(error);
      return;
    }

    const { tasks, withoutLog } = this.plan(logs, done, noLog, replacedDone);
    this.saveSet(DONE_META_KEY, done);
    this.saveSet(NO_LOG_META_KEY, noLog);
    status.total = tasks.length;
    status.noLog = withoutLog.length;
    status.noLogNames = namesByDevice(withoutLog);
    if (tasks.length === 0) {
      status.state = 'done';
      status.finishedAt = this.deps.scheduler.now();
      return;
    }
    status.state = 'running';
    this.deps.event(
      'backfill',
      `Insights backfill started for ${tasks.length} logs`
    );

    let emptyInARow = 0;
    for (const task of tasks) {
      if (this.stopped) return;
      const { signal, log } = task;
      status.current =
        `${signal.deviceName} · ${signal.title}` +
        (task.replaced ? ' (vervangen apparaat / replaced device)' : '');
      try {
        const rows = await this.fill(signal, log);
        status.rows += rows;
        if (task.replaced) status.fromReplaced += rows;
        emptyInARow = 0;
        status.done += 1;
        if (task.replaced) {
          replacedDone.add(task.doneKey);
          this.saveSet(REPLACED_DONE_META_KEY, replacedDone);
        } else {
          done.add(task.doneKey);
          noLog.delete(task.doneKey);
          this.saveSet(DONE_META_KEY, done);
          this.saveSet(NO_LOG_META_KEY, noLog);
        }
      } catch (error) {
        if (this.stopped) return;
        if (error instanceof ShapeError) {
          this.fail(error);
          return;
        }
        if (error instanceof EmptyError) {
          emptyInARow += 1;
          if (emptyInARow >= MAX_EMPTY_IN_A_ROW && status.rows === 0) {
            this.fail(
              new Error(
                `Homey answered without entries for ${emptyInARow} values in a row`
              )
            );
            return;
          }
        }
        status.failed += 1;
        status.done += 1;
        status.lastError = `${signal.deviceName} · ${signal.title}: ${describeError(error)}`;
        this.deps.error('Insights backfill:', status.lastError);
      }
    }

    status.current = null;
    status.state = 'done';
    status.finishedAt = this.deps.scheduler.now();
    this.deps.event(
      'backfill',
      `Insights backfill done: ${status.rows} blocks from ${status.done - status.failed} logs (${status.fromReplaced} from replaced devices), ${status.noLog} values without an Insights log, ${status.failed} failed`,
      {
        rows: status.rows,
        logs: status.done,
        fromReplaced: status.fromReplaced,
        noLog: status.noLog,
        failed: status.failed,
        requests: status.requests,
      }
    );
  }

  private fail(error: unknown): void {
    this.status.state = 'problem';
    this.status.current = null;
    this.status.problem = describeError(error);
    this.status.finishedAt = this.deps.scheduler.now();
    this.deps.error('Insights backfill stopped:', this.status.problem);
    this.deps.event(
      'backfill_error',
      `Insights backfill stopped: ${this.status.problem}`
    );
  }

  /** One request for one log, with the path form Homey accepts. */
  private async entries(log: LogRef, resolution: string): Promise<unknown> {
    const source = this.deps.source();
    await this.pause();
    if (this.stopped) throw new Error('stopped');
    this.status.requests += 1;
    const forms: ('capability' | 'fullId')[] =
      this.idForm === null ? ['capability', 'fullId'] : [this.idForm];
    let lastError: unknown = null;
    for (const form of forms) {
      try {
        const raw = await source.getInsightEntries(
          log.uri,
          form === 'capability' ? log.capability : log.fullId,
          resolution
        );
        this.idForm = form;
        return raw;
      } catch (error) {
        lastError = error;
        if (!(error instanceof WebApiError && error.status === 404)) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  private parsed(raw: unknown): ParsedEntries {
    const parsed = parseEntries(raw);
    if (!parsed.recognised) {
      throw new ShapeError(`entries not understood: ${describeShape(raw)}`);
    }
    return parsed;
  }

  /** Fills one value; returns the number of blocks written. */
  private async fill(signal: SignalRow, log: LogRef): Promise<number> {
    const ownStart = signal.firstSeen;
    const rows: InsightsRow[] = [];

    // Per hour, for the last 14 days, up to the app's own recording.
    const hourly = this.parsed(await this.entries(log, HOURLY_RESOLUTION));
    let cutoff = ownStart;
    if (hourly.res !== null) {
      for (const b of hourly.blocks) {
        if (b.ts + hourly.res <= ownStart) {
          rows.push({ signalId: 0, ts: b.ts, res: hourly.res, value: b.value });
        }
      }
      const first = hourly.times[0];
      if (first !== undefined) cutoff = Math.min(cutoff, first);
    }

    // Per 6 hours, this calendar year, up to where the hours begin.
    const year = this.parsed(await this.entries(log, THIS_YEAR_RESOLUTION));
    if (year.res !== null) {
      for (const b of year.blocks) {
        if (b.ts + year.res <= cutoff) {
          rows.push({ signalId: 0, ts: b.ts, res: year.res, value: b.value });
        }
      }
      // Values right from the start of the year: last year may have more.
      const yearStart = year.times[0];
      const firstKnown = year.blocks[0]?.ts;
      if (
        yearStart !== undefined &&
        firstKnown !== undefined &&
        firstKnown - yearStart <= 2 * 86_400
      ) {
        const last = this.parsed(await this.entries(log, LAST_YEAR_RESOLUTION));
        if (last.res !== null) {
          for (const b of last.blocks) {
            if (b.ts + last.res <= yearStart) {
              rows.push({
                signalId: 0,
                ts: b.ts,
                res: last.res,
                value: b.value,
              });
            }
          }
        }
      }
    }

    if (hourly.times.length === 0 && year.times.length === 0) {
      throw new EmptyError('Homey answered without entries');
    }

    // The signal may have been merged away while this ran.
    const current = this.deps.storage
      .listSignals()
      .find(s => s.key === signal.key);
    if (!current || rows.length === 0) return 0;
    this.deps.storage.writeInsights(
      rows.map(r => ({ ...r, signalId: current.id }))
    );
    return rows.length;
  }
}
